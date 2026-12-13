import Link from "next/link";
import { deleteExpense } from "@/app/actions";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot, pickMonth, supabaseEnabled } from "@/lib/data";
import { dailySales } from "@/lib/daily-sales";
import { monthLabel, shortDay, shortMonth, won } from "@/lib/format";
import { categoryLabel, LEGACY_AD_CATEGORY, monthCosts, monthEnd, recurringActive, type RecurringItem } from "@/lib/profit";
import { loadCosts, loadSalesDays } from "@/lib/supabase/profit";
import { signedInClient } from "@/lib/supabase/server";
import { deleteRecurring, resumeRecurring, stopRecurring } from "./actions";
import ConfirmDelete from "./ConfirmDelete";
import ExpenseForm from "./ExpenseForm";
import { MonthAmountForm, RecurringForm } from "./RecurringForms";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const monthText = (month: string) => `${month.slice(0, 4)}.${Number(month.slice(5))}`;
const period = (r: RecurringItem) => `${monthText(r.start_month)}부터${r.end_month ? ` ${monthText(r.end_month)}까지` : ""}`;

export default async function ExpensesPage({ searchParams }: Props) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;
  const month = pickMonth(snapshot, (await searchParams).month);
  const header = <PageHeader snapshot={snapshot} title="비용 입력" month={month} basePath="/expenses" />;

  if (!supabaseEnabled()) {
    return <main>{header}<p className="lead">비용 입력은 Supabase를 연결하면 쓸 수 있어요.</p></main>;
  }

  const db = await signedInClient();
  const [costs, days] = await Promise.all([loadCosts(db, `${month}-01`, monthEnd(month)), loadSalesDays(db, `${month}-01`, monthEnd(month))]);
  // 광고비는 일별 장부와 같은 계산(dailySales)으로 그 달에 광고센터 광고비가 있는지 본다.
  const hasAdData = (days ?? []).some((day) => day.date <= snapshot.today && dailySales(day).advertising !== null);
  const recurring = costs.recurring ?? [];
  const lines = monthCosts(month, costs.expenses, recurring, { hasAdData, today: snapshot.today });
  // 이 달에 나가는(또는 나갈) 비용 전체. 아직 날짜가 안 온 것은 따로 알려 준다.
  const total = lines.entries.filter((e) => e.status === "counted" || e.status === "upcoming").reduce((sum, e) => sum + e.amount, 0);
  const expenseEntries = lines.entries.filter((e) => e.source === "expense").sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.id - a.id);
  const recurringStatus = new Map(lines.entries.filter((e) => e.source === "recurring").map((e) => [e.id, e]));
  const active = recurring.filter((r) => recurringActive(r, month));
  const other = recurring.filter((r) => !recurringActive(r, month));
  const defaultDate = snapshot.today.startsWith(month) ? snapshot.today : `${month}-01`;

  return (
    <main className="expenses-page">
      {header}
      <p className="lead">
        {monthLabel(month)} 비용 <strong>{won(total)}</strong>(매달 나가는 돈 포함{lines.upcomingTotal > 0 ? `, 아직 안 나간 ${won(lines.upcomingTotal)} 포함` : ""}).{" "}
        <Link href={`/monthly?month=${month}`} className="inline-link">월 손익</Link>의 순수익에서 빠져요.
      </p>

      <section className="panel" id="recurring" aria-labelledby="recurring-title">
        <h2 id="recurring-title">매달 나가는 돈</h2>
        <p className="panel-note">보험료·대출이자처럼 매달 나가는 돈은 한 번만 등록하면 달마다 월 손익에 자동으로 들어가요. 어느 달만 금액이 다르면 항목을 눌러 ‘이 달만 다른 금액’을 넣어 주세요(그 달은 그 금액을 대신 써요. 그 달에 안 나가면 0원).</p>
        {costs.recurring === null ? <p className="alert">아직 쓸 수 없어요. Supabase SQL Editor에서 recurring_expenses.sql을 한 번 실행해 주세요.</p> : <>
          {active.length === 0 && <p className="panel-note">{shortMonth(month)}에 들어가는 항목이 없어요.</p>}
          <ul className="recurring-list">
            {active.map((r) => {
              const entry = recurringStatus.get(r.id);
              const override = entry?.status === "replaced" ? entry.replacement ?? null : null;
              const upcoming = entry?.status === "upcoming";
              const state = override ? (override.amount === 0 ? `${shortMonth(month)}은 안 나가요(0원으로 계산)` : `${shortMonth(month)}만 다른 금액으로 계산해요`)
                : upcoming ? `${shortMonth(month)} ${r.day_of_month}일에 나갈 예정 · 월 손익의 월말 예상에 들어가요`
                : `${shortMonth(month)} 월 손익에 자동으로 들어가요`;
              return <li key={r.id}>
                <details className="recurring-item">
                  <summary>
                    <span><strong>{r.name}</strong><small>{categoryLabel(r.category)}{r.day_of_month ? ` · 매달 ${r.day_of_month}일` : ""} · {period(r)}</small>
                      <small className={override ? "recurring-state replaced" : upcoming ? "recurring-state upcoming" : "recurring-state"}>{state}</small></span>
                    <span className="recurring-amount">
                      <span className="recurring-amount-now">{override ? (override.amount === 0 ? "안 나감" : won(override.amount)) : won(r.amount)}</span>
                      {override && <small className="recurring-amount-usual">평소 {won(r.amount)}</small>}
                    </span>
                  </summary>
                  <MonthAmountForm recurringId={r.id} month={month} />
                  <RecurringForm values={{ ...r, memo: r.memo ?? null }} />
                  <div className="recurring-actions">
                    <form action={stopRecurring}>
                      <input type="hidden" name="id" value={r.id} />
                      <input type="hidden" name="month" value={month} />
                      <button type="submit" className="link-button">{shortMonth(month)}까지만 내고 그만두기</button>
                    </form>
                    <ConfirmDelete action={deleteRecurring} fields={{ id: r.id }} label="잘못 넣었으면 지우기" what={`${r.name} 매달 나가는 돈`} />
                  </div>
                </details>
              </li>;
            })}
          </ul>
          {other.length > 0 && <details className="recurring-other">
            <summary>{shortMonth(month)}에는 들어가지 않는 항목 {other.length}개(끝났거나 아직 시작 전)</summary>
            <ul className="ledger-list">
              {other.map((r) => <li key={r.id}>
                <div><p className="ledger-date">{r.name} · {won(r.amount)}</p><p className="ledger-sub">{categoryLabel(r.category)} · {period(r)}</p></div>
                {r.end_month && r.end_month < month && <form action={resumeRecurring}>
                  <input type="hidden" name="id" value={r.id} />
                  <button type="submit" className="link-button">다시 매달 넣기</button>
                </form>}
              </li>)}
            </ul>
          </details>}
          <details className="recurring-add" open={recurring.length === 0}>
            <summary><strong>매달 나가는 돈 등록</strong></summary>
            <RecurringForm values={{ category: "보험료", name: "", amount: null, start_month: month, end_month: null, day_of_month: null, memo: null }} />
          </details>
        </>}
      </section>

      <section className="panel" aria-labelledby="add-title">
        <h2 id="add-title">비용 추가</h2>
        <ul className="costs-help">
          <li><b>외부 광고비</b>(네이버·인스타 등 쿠팡 밖 광고)는 언제나 월 손익에서 빠져요.</li>
          <li>쿠팡 광고비는 일별 장부에 광고센터 보고서를 올리면 자동으로 들어가요. 여기 ‘쿠팡 광고비(직접 입력)’는 보고서가 없는 달에만 빠져요(두 번 빼지 않게).</li>
          <li>판매비용 화면에 개당 택배비·포장비를 넣었다면 같은 택배비·포장재를 여기에 또 넣지 마세요(두 번 빠져요).</li>
        </ul>
        <ExpenseForm defaultDate={defaultDate} />
      </section>

      <section className="panel" aria-labelledby="list-title">
        <h2 id="list-title">{shortMonth(month)}에 직접 넣은 비용</h2>
        {expenseEntries.length === 0 ? (
          <p className="panel-note">이 달에 직접 넣은 비용이 없어요.</p>
        ) : (
          <ul className="ledger-list">
            {expenseEntries.map((e) => (
              <li key={e.key} className={e.status === "counted" || e.status === "upcoming" ? undefined : "not-counted"}>
                <div>
                  <p className="ledger-date">
                    {categoryLabel(e.category)} · {e.status === "counted" || e.status === "upcoming" ? won(e.amount) : <s>{won(e.amount)}</s>}
                  </p>
                  <p className="ledger-sub">
                    {e.date ? shortDay(e.date) : ""}
                    {e.name !== categoryLabel(e.category) ? ` · ${e.name}` : ""}
                    {e.replacesRecurring && " · 매달 나가는 돈 대신 이 금액"}
                    {e.status === "upcoming" && " · 아직 안 나감(월말 예상 순수익에만 들어가요)"}
                    {e.status === "ads_data" && " · 이미 광고센터 자료가 있어서 이 금액은 빼지 않았어요"}
                  </p>
                </div>
                <ConfirmDelete action={deleteExpense} fields={{ id: e.id }} label="지우기" what={`${categoryLabel(e.category)} ${won(e.amount)}`} />
              </li>
            ))}
          </ul>
        )}
        {hasAdData && expenseEntries.some((e) => e.category === LEGACY_AD_CATEGORY) && <p className="panel-note">줄이 그어진 쿠팡 광고비는 이미 광고센터 자료가 있어서 빼지 않았어요(두 번 빼지 않게). 쿠팡 밖 광고라면 지우고 ‘외부 광고비’로 다시 넣어 주세요.</p>}
      </section>
      <Link href={`/monthly?month=${month}`} className="more">월 손익 보기</Link>
    </main>
  );
}
