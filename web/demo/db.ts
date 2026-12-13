/**
 * 개발자 검토 모드의 장부 데이터베이스: 메모리 안의 Postgres(PGlite)에 실제 supabase/*.sql 을 설치하고 가짜 자료를 넣는다.
 *
 * - Supabase처럼 anon·authenticated·service_role 역할과 auth.uid()를 만든다. 화면 요청은 authenticated 로 실행된다.
 * - SQL 파일은 README의 설치 순서대로. 새 SQL 파일이 생기면 DEMO_SQL_FILES 에 이름만 더하면 된다(없는 파일은 건너뜀).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createFakeSupabase, type DemoUser, type SqlDb } from "./pg-client.ts";
import { buildDemoSeed, type DemoPlan, type Row } from "./seed.ts";

/** supabase/ 폴더의 설치 순서. daily_reports_order_sources.sql 은 예전 장부 업데이트용이라 넣지 않는다. */
// README 'SQL 실행 순서'·docs/UPDATE_GUIDE.md·collector/ledger/tools.py SQL_TABLES 와 같은 순서(세 곳을 함께 고친다).
export const DEMO_SQL_FILES = [
  "schema.sql", "daily_reports.sql", "inventory.sql", "selling_costs.sql",
  "cost_basis.sql", "daily_reports_ads_products.sql", "rg_settlement.sql", "recurring_expenses.sql",
  "namhae_stock.sql",
];

export const DEMO_USER: DemoUser = { id: "00000000-0000-4000-8000-00000000d3e0", email: "demo@example.invalid" };

const SUPABASE_BOOTSTRAP = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
  create function auth.role() returns text language sql stable as $$
    select nullif(current_setting('request.jwt.claim.role', true), '') $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
`;

export function supabaseDir() {
  return process.env.LEDGER_DEMO_SQL_DIR ?? path.join(process.cwd(), "..", "supabase");
}

export type DemoDb = { pg: PGlite; plan: DemoPlan; today: string; createdAt: string; sqlFiles: string[] };

export async function createDemoDb(today: string, nowMs = Date.now()): Promise<DemoDb> {
  const pg = new PGlite();
  await pg.exec("set timezone = 'UTC'");
  await pg.exec(SUPABASE_BOOTSTRAP);
  await pg.query("insert into auth.users (id, email) values ($1, $2)", [DEMO_USER.id, DEMO_USER.email]);

  const dir = supabaseDir();
  const sqlFiles = DEMO_SQL_FILES.filter((file) => existsSync(path.join(dir, file)));
  for (const file of sqlFiles) {
    try {
      await pg.exec(readFileSync(path.join(dir, file), "utf8"));
    } catch (error) {
      throw new Error(`supabase/${file} 설치 중 오류: ${(error as Error).message}`);
    }
  }

  const seed = buildDemoSeed(today, DEMO_USER.id, nowMs);
  // 설치하지 않은 SQL 파일의 표·칸은 건너뛴다(예: namhae_stock.sql 없이 시험하면 남해운송 수량·단가 칸 없이 넣음).
  const tableColumns = new Map<string, Set<string>>();
  for (const { table_name, column_name } of (await pg.query<{ table_name: string; column_name: string }>(
    "select table_name, column_name from information_schema.columns where table_schema = 'public'")).rows) {
    if (!tableColumns.has(table_name)) tableColumns.set(table_name, new Set());
    tableColumns.get(table_name)!.add(column_name);
  }
  const installed = tableColumns;
  // 수집기처럼 관리자 권한(service_role, 행 수준 보안 무시)으로 넣는다.
  const insertTables = (tables: [string, Row[]][]) => pg.transaction(async (tx) => {
    for (const [table, rows] of tables) {
      if (!rows.length) continue;
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((c) => tableColumns.get(table)?.has(c));
      const list = columns.map((c) => `"${c}"`).join(", ");
      await tx.query(`insert into public."${table}" (${list}) select ${list} from json_populate_recordset(null::public."${table}", $1::json)`,
        [JSON.stringify(rows)]);
    }
  });
  await insertTables(seed.tables.filter(([table]) => installed.has(table)));

  // 재고·매입은 사용자가 화면에서 하는 것처럼 로그인 사용자로 함수를 부른다.
  const client = createFakeSupabase(pg as unknown as SqlDb, DEMO_USER);
  const select = async <T>(build: () => PromiseLike<{ data: unknown; error: unknown }>) => {
    const { data, error } = await build();
    if (error) throw new Error(JSON.stringify(error));
    return data as T;
  };
  for await (const [fn, args] of seed.stockCalls(
    (purchase) => select(() => client.from("stock_lots").select("id,sku").eq("purchase_id", purchase).order("line_no")),
    () => select(() => client.from("stock_unallocated_sales").select("sale_key,vendor_item_id,recognition_date,quantity")),
  )) {
    const { error } = await client.rpc(fn, args as Row);
    if (error) throw new Error(`가짜 재고 자료 ${fn} 실패: ${error.message}`);
  }
  await insertTables(seed.lateTables.filter(([table]) => installed.has(table)));
  return { pg, plan: seed.plan, today, createdAt: new Date(nowMs).toISOString(), sqlFiles };
}
