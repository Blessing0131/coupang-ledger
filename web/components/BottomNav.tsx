"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { activeTab, TABS } from "@/lib/nav";

export default function BottomNav() {
  const pathname = usePathname();
  const month = useSearchParams().get("month");
  const query = month ? `?month=${month}` : "";
  if (pathname.startsWith("/login")) return null;
  return (
    <nav className="bottom-nav" aria-label="장부 메뉴">
      {TABS.map((tab) => {
        const active = activeTab(pathname) === tab.href;
        return (
          <Link
            key={tab.href}
            href={`${tab.href}${tab.month ? query : ""}`}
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
