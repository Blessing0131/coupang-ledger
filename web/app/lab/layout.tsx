import Link from "next/link";
import type { ReactNode } from "react";

/** '개발 중' 메뉴 안의 모든 화면 위에 붙는 안내 */
export default function LabLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <p className="mock-note lab-note">
        개발 중인 화면이에요. 실제 정산·지급은 쿠팡 Wing에서 확인하세요.{" "}
        <Link href="/lab" className="inline-link">개발 중 메뉴</Link>
      </p>
      {children}
    </>
  );
}
