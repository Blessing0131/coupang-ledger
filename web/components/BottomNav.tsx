"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

// 정산·지급 화면은 사용자 요청으로 메인 메뉴에서 뺐다. 수집 상태 화면 아래 '개발 중'(/lab)에서 들어간다.
const TABS = [
  { href: "/daily", label: "일별" },
  { href: "/costs", label: "판매비용" },
  { href: "/purchases", label: "매입·환율" },
  { href: "/inventory", label: "재고" },
  { href: "/status", label: "수집 상태" },
];

export default function BottomNav() {
  const pathname = usePathname();
  const month = useSearchParams().get("month");
  const query = month ? `?month=${month}` : "";
  if (pathname.startsWith("/login")) return null;
  return (
    <nav className="bottom-nav" aria-label="장부 메뉴">
      {TABS.map((tab) => {
        const active = pathname.startsWith(tab.href) || (tab.href === "/status" && pathname.startsWith("/lab"));
        return (
          <Link
            key={tab.href}
            href={`${tab.href}${tab.href === "/daily" ? query : ""}`}
            className={active ? "tab active" : "tab"}
            aria-current={active ? "page" : undefined}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
