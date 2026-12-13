import Link from "next/link";
import type { AttentionItem } from "@/lib/attention";

const SHOWN = 3;

function AttentionList({ items }: { items: AttentionItem[] }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={item.key} className={`attention-item attention-${item.level}`}>
          <div>
            <strong>{item.title}</strong>
            <p>{item.detail}</p>
          </div>
          <Link href={item.href} className="attention-action">{item.action}</Link>
        </li>
      ))}
    </ul>
  );
}

/** 직접 넣어야 하는 자료가 빠졌을 때 화면 맨 위에 보이는 알림. 다 채우면 사라진다. */
export default function AttentionPanel({ items }: { items: AttentionItem[] }) {
  if (!items.length) return null;
  const urgent = items.some((item) => item.level === "urgent");
  return (
    <section className={urgent ? "attention attention-urgent" : "attention"} role="alert" aria-labelledby="attention-title">
      <h2 id="attention-title">입력이 필요해요 <span className="attention-count">{items.length}</span></h2>
      <p className="attention-lead">쿠팡이 자동으로 주지 않는 자료예요. 채우면 이 알림이 사라져요.</p>
      <AttentionList items={items.slice(0, SHOWN)} />
      {items.length > SHOWN && (
        <details className="attention-more">
          <summary>나머지 {items.length - SHOWN}건 보기</summary>
          <AttentionList items={items.slice(SHOWN)} />
        </details>
      )}
    </section>
  );
}
