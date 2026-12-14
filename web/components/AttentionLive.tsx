"use client";

import { useEffect, useState } from "react";
import AttentionPanel from "@/components/AttentionPanel";
import type { AttentionItem } from "@/lib/attention";

// 한 화면에서 패널과 오늘 요약 링크가 같은 응답을 쓰도록 한 번만 읽는다.
let pending: Promise<AttentionItem[]> | null = null;
function loadOnce(): Promise<AttentionItem[]> {
  pending ??= fetch("/api/attention", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() as Promise<AttentionItem[]> : []))
    .catch(() => [])
    .finally(() => { setTimeout(() => { pending = null; }, 0); });
  return pending;
}

function useAttention(): AttentionItem[] | null {
  const [items, setItems] = useState<AttentionItem[] | null>(null);
  useEffect(() => {
    let alive = true;
    loadOnce().then((list) => { if (alive) setItems(list); });
    return () => { alive = false; };
  }, []);
  return items;
}

/** '확인할 일 N가지' 알림. 화면을 먼저 보여 주고 알림은 따로 읽어 붙인다. */
export function AttentionLive() {
  const items = useAttention();
  return items ? <AttentionPanel items={items} /> : null;
}

/** 일별 오늘 요약 카드의 '확인할 일' 줄 */
export function AttentionLink({ className }: { className?: string }) {
  const items = useAttention();
  if (!items?.length) return null;
  return <a className={className} href="#attention-title">확인할 일 {items.length}가지 <span>목록 보기 ›</span></a>;
}
