/**
 * Supabase 주소와 Publishable key.
 *
 * NEXT_PUBLIC_ 이름을 쓰면 빌드할 때 값이 코드에 박혀서, 다른 Supabase 를 쓰려면 다시 빌드해야 한다.
 * 그래서 서버에서만 읽는 이름을 쓰고, 요청 때마다 읽는다.
 * - 내 PC: web/.env.local 의 SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY
 * - Cloudflare: 대시보드 → Workers → coupang-ledger → Settings → Variables and Secrets
 */
export function supabaseEnv(): { url: string; key: string } {
  const url = (process.env.SUPABASE_URL ?? "").trim().replace(/\/rest\/v1\/?$/, "").replace(/\/$/, "");
  const key = (process.env.SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  return { url, key };
}

/** 주소와 키가 있으면 Supabase 모드, 없으면 파일 모드. 개발자 검토 모드(LEDGER_DEMO=1)는 가짜 Supabase를 쓴다. */
export function supabaseEnabled(): boolean {
  if (process.env.LEDGER_DEMO === "1") return true;
  const { url, key } = supabaseEnv();
  return Boolean(url && key);
}
