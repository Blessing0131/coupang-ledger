/**
 * 개발자 검토 모드용 가짜 Supabase 클라이언트.
 *
 * 이 장부 코드가 쓰는 supabase-js 기능(from·select·필터·order·range·upsert·rpc·auth)만 흉내 내고,
 * 실제 SQL(supabase/*.sql)을 올린 PGlite(브라우저·Node용 Postgres)에서 PostgREST처럼 실행한다.
 * - 요청마다 트랜잭션을 열고 `authenticated` 역할 + 데모 사용자 ID로 실행하므로 권한·행 수준 보안이 운영과 같다.
 * - 결과는 json_agg로 만들어 PostgREST와 같은 JSON 모양(시각은 UTC ISO, numeric·bigint는 숫자)이다.
 * - 오류는 { code, message, details, hint }. 없는 표는 PGRST205, 없는 함수는 PGRST202.
 *
 * 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

export type Row = Record<string, unknown>;
export type PgError = { code: string; message: string; details: string | null; hint: string | null };
export type Result<T> = { data: T; error: PgError | null; count: number | null; status: number; statusText: string };

/** PGlite의 필요한 부분만. 테스트에서 다른 구현을 넣을 수 있게 좁게 둔다. */
export interface SqlTx {
  query<R = Row>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
  exec(sql: string): Promise<unknown>;
}
export interface SqlDb {
  transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>;
}

export type DemoUser = { id: string; email: string };

type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike" | "in" | "is";
type Filter = { column: string; op: FilterOp; value: unknown; negate?: boolean };
type Order = { column: string; ascending: boolean; nullsFirst?: boolean };
type Embed = { alias: string; table: string; inner: boolean; columns: string[]; on?: string };
type Mutation =
  | { kind: "insert"; rows: Row[]; onConflict?: string; ignoreDuplicates?: boolean; upsert: boolean; defaultToNull: boolean }
  | { kind: "update"; values: Row }
  | { kind: "delete" };

const IDENT = /^[a-z_][a-z0-9_]*$/;
const SQL_OPS: Record<Exclude<FilterOp, "in" | "is">, string> = {
  eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike",
};

function ident(name: string): string {
  if (!IDENT.test(name)) throw new ClientError(`지원하지 않는 이름: ${name}`);
  return `"${name}"`;
}

class ClientError extends Error {}

/** PostgREST처럼 값은 글자로 보내고 Postgres가 칸 형식에 맞춰 바꾸게 한다. 객체·배열은 JSON. */
function param(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && !(value instanceof Date)) return JSON.stringify(value);
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** 칸 형식을 아는 곳(저장·고치기)에서 쓴다. Postgres 배열 칸(text[] 등)에 JS 배열을 넣으면 PostgREST처럼 배열로 받는다. */
function typedParam(type: string | undefined, value: unknown): unknown {
  if (Array.isArray(value) && type?.endsWith("[]")) {
    return "{" + value.map((item) => item === null ? "NULL" : `"${String(item).replace(/["\\]/g, "\\$&")}"`).join(",") + "}";
  }
  return param(value);
}

/** 위 단계 괄호를 지키면서 쉼표로 나눈다. "a,b,rel!inner(c,d)" → ["a","b","rel!inner(c,d)"] */
function splitTop(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text.replace(/\s+/g, "")) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  if (current) out.push(current);
  return out;
}

export function toPgError(error: unknown, kind: "table" | "rpc" = "table", name = ""): PgError {
  if (error instanceof ClientError) return { code: "PGRST100", message: error.message, details: null, hint: null };
  const e = (error ?? {}) as { code?: string; message?: string; detail?: string; hint?: string };
  const message = e.message ?? String(error);
  if (e.code === "42P01" && kind === "table") {
    return { code: "PGRST205", message: `Could not find the table 'public.${name}' in the schema cache`, details: null, hint: null };
  }
  if (e.code === "42883" && kind === "rpc") {
    return { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache`, details: message, hint: null };
  }
  return { code: e.code ?? "PGRST000", message, details: e.detail ?? null, hint: e.hint ?? null };
}

function ok<T>(data: T, status = 200): Result<T> {
  return { data, error: null, count: null, status, statusText: status === 201 ? "Created" : status === 204 ? "No Content" : "OK" };
}
function fail<T>(error: PgError): Result<T> {
  const status = error.code === "PGRST205" || error.code === "PGRST202" ? 404 : error.code === "42501" ? 403 : 400;
  return { data: null as T, error, count: null, status, statusText: "Error" };
}

/** 요청 하나 = 트랜잭션 하나. PostgREST처럼 역할과 사용자를 그 트랜잭션에만 건다. */
async function asUser<T>(db: SqlDb, user: DemoUser, fn: (tx: SqlTx) => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(user.id)) throw new ClientError("사용자 ID 형식이 아니에요.");
  return db.transaction(async (tx) => {
    await tx.exec(`set local role authenticated; set local request.jwt.claim.sub = '${user.id}'; set local request.jwt.claim.role = 'authenticated'`);
    return fn(tx);
  });
}

export class QueryBuilder<T = Row[]> implements PromiseLike<Result<T>> {
  private columns: string | null = null;
  private filters: Filter[] = [];
  private orders: Order[] = [];
  private limitCount: number | null = null;
  private offsetCount: number | null = null;
  private mutation: Mutation | null = null;
  private returning = false;
  private singleMode: "one" | "maybe" | null = null;
  /** select(..., { count: "exact", head: true }): 줄 수만(head 면 줄은 돌려주지 않음) */
  private countMode: { head: boolean } | null = null;

  private db: SqlDb;
  private user: DemoUser;
  private table: string;

  constructor(db: SqlDb, user: DemoUser, table: string) {
    this.db = db;
    this.user = user;
    this.table = table;
  }

  select(columns = "*", options: { count?: "exact"; head?: boolean } = {}): QueryBuilder<T> {
    this.columns = columns;
    if (options.count === "exact" && !this.mutation) this.countMode = { head: Boolean(options.head) };
    if (this.mutation) this.returning = true;
    return this;
  }

  insert(values: Row | Row[], options: { defaultToNull?: boolean } = {}): QueryBuilder<T> {
    this.mutation = { kind: "insert", rows: Array.isArray(values) ? values : [values], upsert: false,
      defaultToNull: options.defaultToNull ?? true };
    return this;
  }

  upsert(values: Row | Row[], options: { onConflict?: string; ignoreDuplicates?: boolean; defaultToNull?: boolean } = {}): QueryBuilder<T> {
    this.mutation = { kind: "insert", rows: Array.isArray(values) ? values : [values], upsert: true,
      onConflict: options.onConflict, ignoreDuplicates: options.ignoreDuplicates, defaultToNull: options.defaultToNull ?? true };
    return this;
  }

  update(values: Row): QueryBuilder<T> {
    this.mutation = { kind: "update", values };
    return this;
  }

  delete(): QueryBuilder<T> {
    this.mutation = { kind: "delete" };
    return this;
  }

  private filter(column: string, op: FilterOp, value: unknown, negate = false) {
    this.filters.push({ column, op, value, negate });
    return this;
  }
  eq(column: string, value: unknown) { return this.filter(column, "eq", value); }
  neq(column: string, value: unknown) { return this.filter(column, "neq", value); }
  gt(column: string, value: unknown) { return this.filter(column, "gt", value); }
  gte(column: string, value: unknown) { return this.filter(column, "gte", value); }
  lt(column: string, value: unknown) { return this.filter(column, "lt", value); }
  lte(column: string, value: unknown) { return this.filter(column, "lte", value); }
  like(column: string, value: string) { return this.filter(column, "like", value); }
  ilike(column: string, value: string) { return this.filter(column, "ilike", value); }
  in(column: string, values: readonly unknown[]) { return this.filter(column, "in", [...values]); }
  is(column: string, value: null | boolean) { return this.filter(column, "is", value); }
  /** supabase-js not(column, op, value). in 은 PostgREST 글자 "(a,b)" 대신 배열도 받는다. */
  not(column: string, op: FilterOp, value: unknown) {
    if (!(op in SQL_OPS) && op !== "is" && op !== "in") throw new ClientError(`지원하지 않는 not 조건: ${op}`);
    const list = op === "in" && typeof value === "string" ? value.replace(/^\(|\)$/g, "").split(",").filter(Boolean) : value;
    return this.filter(column, op, list, true);
  }

  order(column: string, options: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    this.orders.push({ column, ascending: options.ascending ?? true, nullsFirst: options.nullsFirst });
    return this;
  }
  limit(count: number) {
    this.limitCount = count;
    return this;
  }
  range(from: number, to: number) {
    this.offsetCount = from;
    this.limitCount = to - from + 1;
    return this;
  }
  maybeSingle(): QueryBuilder<Row | null> {
    this.singleMode = "maybe";
    return this as unknown as QueryBuilder<Row | null>;
  }
  single(): QueryBuilder<Row> {
    this.singleMode = "one";
    return this as unknown as QueryBuilder<Row>;
  }

  then<A = Result<T>, B = never>(
    onfulfilled?: ((value: Result<T>) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.run().then(onfulfilled, onrejected);
  }

  private async run(): Promise<Result<T>> {
    try {
      return await asUser(this.db, this.user, (tx) => this.execute(tx));
    } catch (error) {
      return fail<T>(toPgError(error, "table", this.table));
    }
  }

  private async execute(tx: SqlTx): Promise<Result<T>> {
    const params: unknown[] = [];
    const embeds = this.columns && !this.mutation ? await this.parseEmbeds(tx) : [];
    if (!this.mutation) {
      const where = this.whereSql(params, embeds);
      const sql = `select coalesce(json_agg(_t), '[]'::json) as data from (${this.selectSql(embeds)} from public.${ident(this.table)} _b`
        + embeds.map((e) => this.joinSql(e)).join("") + where + this.orderSql(embeds) + this.pageSql() + ") _t";
      const rows = (await tx.query<{ data: Row[] }>(sql, params)).rows[0].data;
      if (this.countMode) {
        const countParams: unknown[] = [];
        const counted = (await tx.query<{ n: number }>(`select count(*)::int as n from public.${ident(this.table)} _b`
          + embeds.map((e) => this.joinSql(e)).join("") + this.whereSql(countParams, embeds), countParams)).rows[0].n;
        return { ...this.shape(this.countMode.head ? [] : rows), ...(this.countMode.head ? { data: null as T } : {}), count: counted };
      }
      return this.shape(rows);
    }
    let body: string;
    if (this.mutation.kind === "insert") body = await this.insertSql(tx, this.mutation, params);
    else if (this.mutation.kind === "update") {
      const types = await this.columnTypes(tx);
      const sets = Object.entries(this.mutation.values).filter(([, v]) => v !== undefined)
        .map(([column, value]) => `${ident(column)} = $${params.push(typedParam(types.get(column), value))}::${types.get(column) ?? "text"}`);
      if (!sets.length) throw new ClientError("바꿀 값이 없어요.");
      body = `update public.${ident(this.table)} _b set ${sets.join(", ")}${this.whereSql(params, [])}`;
    } else {
      body = `delete from public.${ident(this.table)} _b${this.whereSql(params, [])}`;
    }
    if (!this.returning) {
      await tx.query(body, params);
      return ok(null as T, this.mutation.kind === "insert" ? 201 : 204);
    }
    const sql = `with _m as (${body} returning *) select coalesce(json_agg(_t), '[]'::json) as data from (${this.selectSql([])} from _m _b${this.orderSql([])}) _t`;
    const rows = (await tx.query<{ data: Row[] }>(sql, params)).rows[0].data;
    return this.shape(rows, this.mutation.kind === "insert" ? 201 : 200);
  }

  private shape(rows: Row[], status = 200): Result<T> {
    if (this.singleMode === null) return ok(rows as T, status);
    if (rows.length > 1 || (this.singleMode === "one" && rows.length === 0)) {
      return fail<T>({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned",
        details: `The result contains ${rows.length} rows`, hint: null });
    }
    return ok((rows[0] ?? null) as T, status);
  }

  private async parseEmbeds(tx: SqlTx): Promise<Embed[]> {
    const embeds: Embed[] = [];
    for (const item of splitTop(this.columns ?? "*")) {
      const match = item.match(/^(?:([a-z_][a-z0-9_]*):)?([a-z_][a-z0-9_]*)(!inner|!left)?\((.*)\)$/);
      if (!match) continue;
      const [, alias, table, hint, inner] = match;
      embeds.push({ alias: alias ?? table, table, inner: hint === "!inner", columns: splitTop(inner) });
    }
    for (const embed of embeds) {
      ident(embed.table);
      // 이 표에서 끼워 넣는 표로 가는 외래 키(다대일)만 지원한다.
      const fk = await tx.query<{ col: string; ref: string }>(
        `select a.attname as col, af.attname as ref from pg_constraint c
           join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
           join pg_attribute af on af.attrelid = c.confrelid and af.attnum = c.confkey[1]
          where c.contype = 'f' and c.conrelid = $1::regclass and c.confrelid = $2::regclass and cardinality(c.conkey) = 1`,
        [`public.${this.table}`, `public.${embed.table}`]);
      if (fk.rows.length !== 1) throw new ClientError(`${this.table} → ${embed.table} 연결을 찾지 못했어요.`);
      embed.on = `${ident(embed.alias)}.${ident(fk.rows[0].ref)} = _b.${ident(fk.rows[0].col)}`;
    }
    return embeds;
  }

  private joinSql(embed: Embed): string {
    return ` ${embed.inner ? "join" : "left join"} public.${ident(embed.table)} ${ident(embed.alias)} on ${embed.on}`;
  }

  private selectSql(embeds: Embed[]): string {
    const parts = splitTop(this.columns ?? "*").map((item) => {
      if (item === "*") return "_b.*";
      const embed = embeds.find((e) => item.startsWith(e.alias + ":") || item.startsWith(e.table + "!") || item.startsWith(e.table + "("));
      if (embed) {
        const fields = embed.columns.map((c) => c === "*" ? null : `'${ident(c).slice(1, -1)}', ${ident(embed.alias)}.${ident(c)}`);
        const object = fields.includes(null) ? `to_json(${ident(embed.alias)}.*)` : `json_build_object(${fields.join(", ")})`;
        return `${object} as ${ident(embed.alias)}`;
      }
      const [alias, column] = item.includes(":") ? item.split(":") : [item, item];
      return column === alias ? `_b.${ident(column)}` : `_b.${ident(column)} as ${ident(alias)}`;
    });
    return `select ${parts.join(", ")}`;
  }

  private columnSql(column: string, embeds: Embed[]): string {
    const [first, second] = column.split(".");
    if (second !== undefined) {
      if (!embeds.some((e) => e.alias === first)) throw new ClientError(`${first}를 select에 넣어야 걸러요.`);
      return `${ident(first)}.${ident(second)}`;
    }
    return `_b.${ident(first)}`;
  }

  private whereSql(params: unknown[], embeds: Embed[]): string {
    if (!this.filters.length) return "";
    const parts = this.filters.map((f) => {
      const sql = this.filterSql(f, params, embeds);
      return f.negate ? `not (${sql})` : sql;
    });
    return ` where ${parts.join(" and ")}`;
  }

  private filterSql({ column, op, value }: Filter, params: unknown[], embeds: Embed[]): string {
    {
      const col = this.columnSql(column, embeds);
      if (op === "is") {
        if (value === null) return `${col} is null`;
        if (value === true || value === false) return `${col} is ${value}`;
        throw new ClientError("is 에는 null·true·false만 쓸 수 있어요.");
      }
      if (op === "in") {
        const list = value as unknown[];
        return list.length ? `${col} in (${list.map((v) => "$" + params.push(param(v))).join(", ")})` : "false";
      }
      return `${col} ${SQL_OPS[op]} $${params.push(param(value))}`;
    }
  }

  private orderSql(embeds: Embed[]): string {
    if (!this.orders.length) return "";
    return " order by " + this.orders.map((o) => `${this.columnSql(o.column, embeds)} ${o.ascending ? "asc" : "desc"}`
      + (o.nullsFirst === undefined ? "" : o.nullsFirst ? " nulls first" : " nulls last")).join(", ");
  }

  private pageSql(): string {
    return (this.limitCount !== null ? ` limit ${Math.max(0, Math.trunc(this.limitCount))}` : "")
      + (this.offsetCount !== null ? ` offset ${Math.max(0, Math.trunc(this.offsetCount))}` : "");
  }

  private async insertSql(tx: SqlTx, m: Extract<Mutation, { kind: "insert" }>, params: unknown[]): Promise<string> {
    if (!m.rows.length) throw new ClientError("저장할 줄이 없어요.");
    // supabase-js처럼 모든 줄의 칸 이름을 합친다. 어떤 줄에 칸이 없으면 defaultToNull에 따라 NULL 또는 기본값.
    const columns = [...new Set(m.rows.flatMap((row) => Object.keys(row).filter((key) => row[key] !== undefined)))];
    // 여러 줄 VALUES 에서는 Postgres가 값 형식을 추측하지 못하므로 칸 형식으로 바꿔 넣는다.
    const types = await this.columnTypes(tx);
    const value = (c: string, v: unknown) => {
      if (!types.has(c)) throw new ClientError(`${this.table} 표에 ${c} 칸이 없어요.`);
      return `$${params.push(typedParam(types.get(c), v))}::${types.get(c)}`;
    };
    const values = m.rows.map((row) => "(" + columns.map((c) =>
      row[c] === undefined ? (m.defaultToNull ? "null" : "default") : value(c, row[c])).join(", ") + ")");
    let sql = `insert into public.${ident(this.table)} as _b (${columns.map(ident).join(", ")}) values ${values.join(", ")}`;
    if (m.upsert) {
      const target = m.onConflict ? m.onConflict.split(",").map((c) => c.trim()) : await this.primaryKey(tx);
      const updates = columns.filter((c) => !target.includes(c));
      sql += ` on conflict (${target.map(ident).join(", ")}) do `
        + (m.ignoreDuplicates || !updates.length ? "nothing" : "update set " + updates.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(", "));
    }
    return sql;
  }

  private async columnTypes(tx: SqlTx): Promise<Map<string, string>> {
    const { rows } = await tx.query<{ name: string; type: string }>(
      `select attname as name, format_type(atttypid, atttypmod) as type from pg_attribute
        where attrelid = $1::regclass and attnum > 0 and not attisdropped`, [`public.${this.table}`]);
    return new Map(rows.map((r) => [r.name, r.type]));
  }

  private async primaryKey(tx: SqlTx): Promise<string[]> {
    const { rows } = await tx.query<{ name: string }>(
      `select a.attname as name from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = $1::regclass and i.indisprimary`, [`public.${this.table}`]);
    return rows.map((r) => r.name);
  }
}

async function callRpc(db: SqlDb, user: DemoUser, name: string, args: Row): Promise<Result<unknown>> {
  try {
    return await asUser(db, user, async (tx) => {
      const params: unknown[] = [];
      const named = Object.entries(args).filter(([, v]) => v !== undefined)
        .map(([key, value]) => `${ident(key)} => $${params.push(param(value))}`);
      const fn = (await tx.query<{ ret: string }>(
        "select prorettype::regtype::text as ret from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace", [name])).rows;
      if (!fn.length) return fail<unknown>(toPgError({ code: "42883", message: `function public.${name} does not exist` }, "rpc", name));
      const call = `public.${ident(name)}(${named.join(", ")})`;
      if (fn[0].ret === "void") {
        await tx.query(`select ${call}`, params);
        return ok(null);
      }
      return ok((await tx.query<{ data: unknown }>(`select to_json(${call}) as data`, params)).rows[0].data);
    });
  } catch (error) {
    return fail<unknown>(toPgError(error, "rpc", name));
  }
}

/** supabase-js의 SupabaseClient 중 이 장부가 쓰는 부분 */
export function createFakeSupabase(db: SqlDb, user: DemoUser) {
  const authUser = {
    id: user.id, email: user.email, aud: "authenticated", role: "authenticated",
    app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00+00:00",
  };
  return {
    from: (table: string) => new QueryBuilder(db, user, table),
    rpc: (name: string, args: Row = {}) => callRpc(db, user, name, args),
    auth: {
      getUser: async () => ({ data: { user: authUser }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      signInWithPassword: async (_: { email: string; password: string }) => ({ data: { user: authUser, session: null }, error: null }),
      signOut: async () => ({ error: null }),
    },
  };
}

export type FakeSupabase = ReturnType<typeof createFakeSupabase>;
