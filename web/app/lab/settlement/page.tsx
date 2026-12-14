import Link from "next/link";
import DailyBars from "@/components/DailyBars";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot, pickMonth, profitBreakdown } from "@/lib/data";
import { dayLabel, daysUntil, monthLabel, shortDay, signedWon, won } from "@/lib/format";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function SettlementPage({ searchParams }: Props) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;

  const month = pickMonth(snapshot, (await searchParams).month);
  const summary = snapshot.summaries[month];
  const products = snapshot.products[month] ?? [];
  const receipt = profitBreakdown(summary, products);
  const upcoming = snapshot.payouts
    .filter((p) => p.status !== "DONE" && p.date >= snapshot.today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const nextPayout = upcoming[0];
  const missing = summary.missingCost.length;

  return (
    <main>
      <PageHeader snapshot={snapshot} title={`${monthLabel(month)} 정산 요약 (개발 중)`} month={month} basePath="/lab/settlement" />

      {snapshot.warnings.map((w) => (
        <p key={w} className="alert alert-danger" role="alert">
          {w}
        </p>
      ))}

      <Link className="inline-link" href={`/lab/closing?month=${month}`}>지난달까지 환불·비용과 거래 차이 대조</Link>
      <section className="receipt" aria-labelledby="receipt-title">
        <h2 id="receipt-title" className="receipt-title">
          정산 기준 잠정 이익
        </h2>
        <p className="receipt-sub">매출 인식일 기준입니다. 수기 비용만 차감해 광고·물류비가 빠질 수 있어요.</p>
        <dl className="receipt-lines">
          <div className="line">
            <dt>쿠팡 정산액</dt>
            <dd>{won(receipt.settlement)}</dd>
          </div>
          {receipt.excluded !== 0 && (
            <div className="line muted">
              <dt>원가 미입력 상품 제외</dt>
              <dd>{signedWon(-receipt.excluded)}</dd>
            </div>
          )}
          <div className="line">
            <dt>매입원가</dt>
            <dd>{signedWon(-receipt.cost)}</dd>
          </div>
          <div className="line">
            <dt>
              <Link href={`/expenses?month=${month}`} className="inline-link">
                광고비·택배비 등 비용
              </Link>
            </dt>
            <dd>{signedWon(-receipt.expenses)}</dd>
          </div>
        </dl>
        <div className="receipt-total">
          <span>예상이익</span>
          <strong className={receipt.profit < 0 ? "loss" : undefined}>{won(receipt.profit)}</strong>
        </div>
        {missing > 0 && (
          <Link href={`/lab/products?month=${month}`} className="receipt-fix">
            원가를 입력하지 않은 상품 {missing}개가 있어요. 입력하면 이익이 정확해져요
          </Link>
        )}
      </section>

      <section className="panel" aria-labelledby="orders-title">
        <div className="panel-head">
          <h2 id="orders-title">주문금액</h2>
          <p className="panel-figure">{won(summary.orderNet)}</p>
        </div>
        <p className="panel-note">
          주문일 기준 {summary.orderCount}건. 취소·반품 {summary.claimCount}건 {won(summary.orderClaimed)}은 뺐어요
        </p>
        <DailyBars days={snapshot.daily[month] ?? []} today={snapshot.today} />
      </section>

      <section className="panel passbook" aria-labelledby="payout-title">
        <h2 id="payout-title">통장에 들어올 돈</h2>
        {nextPayout ? (
          <>
            <div className="passbook-next">
              <div>
                <p className="passbook-date">{dayLabel(nextPayout.date)}</p>
                <p className="passbook-when">
                  {daysUntil(nextPayout.date, snapshot.today) === 0
                    ? "오늘 지급"
                    : `${daysUntil(nextPayout.date, snapshot.today)}일 뒤 지급 예정`}
                </p>
              </div>
              <p className="passbook-amount">{won(nextPayout.amount)}</p>
            </div>
            <p className="panel-note">
              {shortDay(nextPayout.from)}~{shortDay(nextPayout.to)}에 확정된 매출분
            </p>
            {upcoming.length > 1 && (
              <ul className="passbook-rest">
                {upcoming.slice(1, 3).map((p) => (
                  <li key={p.date}>
                    <span>{dayLabel(p.date)}</span>
                    <span>{won(p.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="panel-note">예정된 지급이 없어요.</p>
        )}
        <Link href={`/lab/payouts?month=${month}`} className="more">
          지급 내역 전체 보기
        </Link>
      </section>
    </main>
  );
}
