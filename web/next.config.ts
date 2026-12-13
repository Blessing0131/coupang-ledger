import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 같은 와이파이의 휴대폰에서 개발 서버를 열 수 있게 한다(npm run dev:phone).
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "172.16.*.*"],
  // 정산 리포트·광고 보고서 업로드는 화면에서 나눠 보내지만(묶음당 1.5MB 안팎), 여유를 둔다(기본 1MB).
  experimental: { serverActions: { bodySizeLimit: "8mb" } },
};

export default nextConfig;
