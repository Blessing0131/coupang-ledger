/**
 * 개발자 검토 모드(npm run demo): 쿠팡 키와 Supabase 없이 가짜 자료로 모든 화면을 확인한다.
 * 켜는 방법은 환경 변수 LEDGER_DEMO=1 하나뿐이다. 운영(Cloudflare) 빌드에는 데모 코드가 들어가지 않는다.
 */
export function demoMode(): boolean {
  return process.env.LEDGER_DEMO === "1";
}

/** 데모 서버 코드. 운영 빌드에서는 next.config.ts 가 빈 모듈(demo/runtime-off.ts)로 바꾼다. */
export function demoRuntime() {
  return import("@/demo/runtime");
}
