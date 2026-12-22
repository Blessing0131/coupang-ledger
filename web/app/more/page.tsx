import Link from "next/link";
import { MORE_ITEMS } from "@/lib/nav";

export const dynamic = "force-dynamic";

/** 하단 메뉴에 다 넣지 못한 화면들 */
export default function MorePage() {
  return (
    <main>
      <header className="page-header">
        <div className="header-row"><h1>더보기</h1></div>
      </header>
      <ul className="lab-list more-list">
        <li className="panel">
          <a href="/pc-ledger/index.html" className="inline-link">PC 장부 보기</a>
          <p className="panel-note">PC에서 저장한 WING 판매, 광고비와 옵션별 마진을 확인해요.</p>
        </li>
        <li className="panel">
          <a href="/daily?view=orders" className="inline-link">기존 주문 장부 보기</a>
          <p className="panel-note">쿠팡 주문 내역과 판매 자료를 대조할 때 사용하세요.</p>
        </li>
        {MORE_ITEMS.map((item) => (
          <li key={item.href} className="panel">
            <Link href={item.href} className="inline-link">{item.title}</Link>
            <p className="panel-note">{item.text}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
