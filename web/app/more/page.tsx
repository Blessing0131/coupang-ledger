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
