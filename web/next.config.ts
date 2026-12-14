import path from "node:path";
import type { NextConfig } from "next";

// 개발자 검토 모드(npm run demo)일 때만 가짜 장부(demo/runtime.ts)를 넣는다.
// 그 밖의 빌드(Cloudflare 배포 포함)에서는 빈 모듈로 바꿔 PGlite와 가짜 자료가 들어가지 않게 한다.
const demo = process.env.LEDGER_DEMO === "1";
const demoAlias: Record<string, string> = demo ? {} : { "@/demo/runtime": "./demo/runtime-off.ts" };

const nextConfig: NextConfig = {
  // 같은 와이파이의 휴대폰에서 개발 서버를 열 수 있게 한다(npm run dev:phone).
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "172.16.*.*"],
  // 정산 리포트·광고 보고서 업로드는 화면에서 나눠 보내지만(묶음당 1.5MB 안팎), 여유를 둔다(기본 1MB).
  experimental: { serverActions: { bodySizeLimit: "8mb" } },
  // 데모용 메모리 데이터베이스는 묶지 않고 node_modules에서 바로 읽는다(wasm 파일 때문).
  serverExternalPackages: ["@electric-sql/pglite"],
  turbopack: { resolveAlias: demoAlias },
  webpack(config) {
    if (!demo) config.resolve.alias = { ...config.resolve.alias, "@/demo/runtime$": path.join(process.cwd(), "demo", "runtime-off.ts") };
    return config;
  },
};

export default nextConfig;
