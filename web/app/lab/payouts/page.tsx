import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot } from "@/lib/data";
import { dayLabel, daysUntil, shortDay, won } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function PayoutsPage() {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;

  const upcoming = snapshot.payouts
    .filter((p) => p.status !== "DONE")
    .sort((a, b) => a.date.localeCompare(b.date));
  const done = snapshot.payouts.filter((p) => p.status === "DONE");
  const upcomingTotal = upcoming.reduce((sum, p) => sum + p.amount, 0);

  return (
    <main>
      <PageHeader snapshot={snapshot} title="지급 (개발 중)" />
      <p className="lead">
        앞으로 들어올 돈 <strong>{won(upcomingTotal)}</strong> ({upcoming.length}회)
      </p>

      <section className="panel" aria-labelledby="upcoming-title">
        <h2 id="upcoming-title">지급 예정</h2>
        {upcoming.length === 0 ? (
          <p className="panel-note">예정된 지급이 없어요.</p>
        ) : (
          <ul className="ledger-list">
            {upcoming.map((p) => (
              <li key={`${p.date}-${p.status}`}>
                <div>
                  <p className="ledger-date">{dayLabel(p.date)}</p>
                  <p className="ledger-sub">
                    {shortDay(p.from)}~{shortDay(p.to)} 매출분 · {daysUntil(p.date, snapshot.today)}일 뒤
                  </p>
                </div>
                <p className="ledger-amount">{won(p.amount)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="done-title">
        <h2 id="done-title">지급 완료</h2>
        {done.length === 0 ? (
          <p className="panel-note">아직 지급된 내역이 없어요.</p>
        ) : (
          <ul className="ledger-list">
            {done.map((p) => (
              <li key={`${p.date}-${p.status}`}>
                <div>
                  <p className="ledger-date">{dayLabel(p.date)}</p>
                  <p className="ledger-sub">
                    {shortDay(p.from)}~{shortDay(p.to)} 매출분
                  </p>
                </div>
                <p className="ledger-amount done">{won(p.amount)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="footnote">
        진행 중인 주의 지급 예정액은 매출이 더 확정되면 늘어나요. 실제 지급액은 WING 정산 화면과 함께 확인하세요.
      </p>
    </main>
  );
}
