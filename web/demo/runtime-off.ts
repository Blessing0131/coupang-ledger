/**
 * 운영 빌드에서 demo/runtime.ts 자리에 들어가는 빈 모듈(next.config.ts 참고).
 * 개발자 검토 모드가 아닐 때 PGlite와 가짜 자료가 빌드에 들어가지 않게 한다.
 */
import type * as Runtime from "./runtime.ts";

const off = (): never => {
  throw new Error("개발자 검토 모드가 아니에요. web 폴더에서 npm run demo 로 켜 주세요.");
};

export const demoClient: typeof Runtime.demoClient = async () => off();
export const resetDemo: typeof Runtime.resetDemo = async () => off();
export const demoStatus: typeof Runtime.demoStatus = async () => off();
export const demoSample: typeof Runtime.demoSample = async () => off();
