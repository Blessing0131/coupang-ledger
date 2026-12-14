import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import Link from "next/link";
import BottomNav from "@/components/BottomNav";
import { demoMode } from "@/lib/demo";
import "./globals.css";
// 마무리 손질 B 의 스타일(다른 작업자가 채움). globals.css 뒤에 읽는다.
import "./polish-b.css";

export const metadata: Metadata = {
  title: "쿠팡 장부",
  description: "쿠팡 판매·광고·마진을 한곳에서 보는 장부",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "쿠팡 장부", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#EEF1F6",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
      </head>
      <body>
        {demoMode() && (
          <p className="demo-banner" role="note">
            개발자 검토용 가짜 데이터예요. <Link href="/lab/dev">검토 안내</Link>
          </p>
        )}
        <div className="app">{children}</div>
        <Suspense fallback={null}>
          <BottomNav />
        </Suspense>
      </body>
    </html>
  );
}
