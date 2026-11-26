import type { DailyRow } from "@/lib/data";
import { won } from "@/lib/format";

/** 하루 주문금액 막대. 오늘은 진하게, 아직 오지 않은 날은 비워 둔다. */
export default function DailyBars({ days, today }: { days: DailyRow[]; today: string }) {
  if (days.length === 0) return null;
  const max = Math.max(1, ...days.map((d) => d.orders));
  const best = days.reduce((a, b) => (b.orders > a.orders ? b : a));
  const width = 320;
  const height = 72;
  const gap = 2;
  const barW = (width - gap * (days.length - 1)) / days.length;

  return (
    <figure className="bars">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`하루 주문금액, 가장 많은 날 ${best.date} ${won(best.orders)}`}>
        {days.map((d, i) => {
          const future = d.date > today;
          const h = future ? 2 : Math.max(2, (d.orders / max) * (height - 4));
          return (
            <rect
              key={d.date}
              x={i * (barW + gap)}
              y={height - h}
              width={barW}
              height={h}
              rx={1.5}
              className={future ? "bar future" : d.date === today ? "bar today" : "bar"}
            >
              <title>{`${d.date} ${won(d.orders)}`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption>
        <span>1일</span>
        <span>가장 많은 날 {Number(best.date.slice(8))}일 · {won(best.orders)}</span>
        <span>{days.length}일</span>
      </figcaption>
    </figure>
  );
}
