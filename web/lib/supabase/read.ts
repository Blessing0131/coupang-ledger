export function todayKst(): string {
  return new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
}

export function missingRelation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error
    && (error.code === "42P01" || error.code === "PGRST205"));
}

/** Supabase는 한 번에 1000줄까지 돌려주므로 끝까지 나눠 받는다. */
export async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

/** fetchAll 과 같지만 표·뷰가 아직 없으면(SQL 실행 전) null. */
export async function fetchAllIfExists<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  try {
    return await fetchAll(build);
  } catch (error) {
    if (missingRelation(error)) return null;
    throw error;
  }
}
