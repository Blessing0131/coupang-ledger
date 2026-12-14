import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import AttentionPanel from "@/components/AttentionPanel";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot, pickMonth, supabaseEnabled } from "@/lib/data";
import { monthLabel, shortDay, shortMonth, signedWon, won } from "@/lib/format";
import { vatView } from "@/lib/margin";
import { change, type CostEntry, type CostLine, type MonthProfit } from "@/lib/profit";
import { loadAttention } from "@/lib/supabase/attention";
import { loadMonthProfit } from "@/lib/supabase/profit";
import type { AttentionItem } from "@/lib/attention";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const pct = (rate: number | null) => (rate === null ? "" : `${(rate * 100).toFixed(1)}%`);
const minus = (value: number) => signedWon(-value);
const flags = (...list: (string | false | null | undefined)[]) => list.filter(Boolean).join("·");
/** 일별 장부와 같은 표시: " (잠정·일부)" */
const marks = (tentative: boolean, partial: boolean) => {
  const text = flags(tentative && "잠정", partial && "일부");
  return text ? ` (${text})` : "";
};

function Amount({ value, pending = "계산 대기" }: { value: number | null; pending?: string }) {
  if (value === null) return <span className="pending">{pending}</span>;
  return <span className={value < 0 ? "loss" : undefined}>{won(value)}</span>;
}

function entryNote(e: CostEntry) {
  const later = e.status === "upcoming" ? " · 아직 안 나감" : "";
  if (e.source === "recurring") {
    return e.status === "replaced" ? "매달 나가는 돈 · 그 달은 따로 넣은 금액을 써요" : `매달 나가는 돈${e.dayOfMonth ? ` · 매달 ${e.dayOfMonth}일` : ""}${later}`;
  }
  return `${e.date ? shortDay(e.date) : ""} 직접 입력${e.replacesRecurring ? " · 매달 나가는 돈 대신" : ""}${later}`;
}

/** 아직 안 나간 비용 한 줄 안내: "25일 자동차 보험, 28일 네이버 검색광고" */
const upcomingText = (list: CostEntry[]) => list.slice(0, 3).map((e) => `${e.dueDay ? `${e.dueDay}일 ` : ""}${e.name}`).join(", ")
  + (list.length > 3 ? ` 외 ${list.length - 3}건` : "");

/** 비용 항목 아래 내역. 하나뿐이면 항목 이름 아래 한 줄로, 여럿이면 목록으로 */
function CostLines({ line }: { line: CostLine }) {
  if (line.entries.length <= 1) return null;
  return <ul className="profit-entries">
    {line.entries.map((e) => <li key={e.key} className={e.status === "counted" ? undefined : "not-counted"}>
      <span><span className="profit-entry-name">{e.name}</span><small>{entryNote(e)}</small></span>
      {e.status === "counted" ? <span>{minus(e.amount)}</span> : e.status === "upcoming" ? <span className="upcoming">({won(e.amount)})</span> : <s>{won(e.amount)}</s>}
    </li>)}
  </ul>;
}

function OneEntry({ line }: { line: CostLine }) {
  if (line.entries.length !== 1) return null;
  const e = line.entries[0];
  return <small>{e.name !== line.label ? `${e.name} · ` : ""}{entryNote(e)}</small>;
}

function Receipt({ p, vatLabel, current }: { p: MonthProfit; vatLabel: string; current: boolean }) {
  return (
    <section className="receipt profit-receipt" aria-labelledby="receipt-title">
      <h2 id="receipt-title" className="receipt-title">{monthLabel(p.month)} 손익</h2>
      <p className="receipt-sub">판매일 기준 · {vatLabel}{p.through ? ` · ${shortDay(p.through)}까지` : ""}</p>
      <dl className="receipt-lines">
        <div className="line"><dt>매출{marks(p.tentative, p.waitingDays > 0)}</dt><dd><Amount value={p.revenue} pending="매출 자료 없음" /></dd></div>
        {p.pending.revenue !== 0 && <div className="line muted">
          <dt>원가·비용 입력 필요 매출 (마진에서 빠짐)
            <small>{flags(p.pending.options > 0 && `원가·판매비용 없는 옵션 ${p.pending.options}개`, p.pending.noItemDays > 0 && `상품별 파일 없는 날 ${p.pending.noItemDays}일`)
              || "반올림 차이"} · 아래 계산에서 뺐어요</small></dt>
          <dd>{minus(p.pending.revenue)}</dd></div>}
        <div className="line"><dt>판매수수료</dt><dd>{minus(p.fee)}</dd></div>
        <div className="line"><dt>배송·물류비·포장비</dt><dd>{minus(p.logistics)}</dd></div>
        <div className="line"><dt>매입원가</dt><dd>{minus(p.cost)}</dd></div>
        <div className="line subtotal"><dt>판매 마진{marks(p.tentative, p.marginPartial)}
          {p.marginRate !== null && <small>마진율 {pct(p.marginRate)}</small>}</dt>
          <dd><Amount value={p.salesMargin} /></dd></div>
        <div className="line"><dt>쿠팡 광고비{marks(false, p.adMissingDays.length > 0 && p.coupangAds !== null)}
          {p.adMissingDays.length > 0 && <small>광고비 자료 없는 날 {p.adMissingDays.length}일</small>}</dt>
          <dd>{p.coupangAds === null ? <span className="pending">광고비 자료 없음</span> : minus(p.coupangAds)}</dd></div>
        {p.coupangAds !== null && p.adSplit.hasOptions && <div className="line muted ad-split">
          <dt><small>상품별로 나눈 광고비 {won(p.adSplit.allocated)} · 상품을 알 수 없는 광고비 {won(p.adSplit.unallocated)}(합계에 포함)
            {p.adSplit.overDays.length + p.adSplit.noTotalDays.length > 0 && ` · 확인 필요한 날 ${p.adSplit.overDays.length + p.adSplit.noTotalDays.length}일`}
            {" "}· 나눠 보기만 해요</small></dt><dd /></div>}
        <div className="line"><dt>외부 광고비<OneEntry line={p.externalAds} /></dt><dd>{minus(p.externalAds.amount)}</dd></div>
        <CostLines line={p.externalAds} />
        {p.fixed.map((line) => <div key={line.category} className="line-group">
          <div className="line"><dt>{line.label}<OneEntry line={line} /></dt><dd>{minus(line.amount)}</dd></div>
          <CostLines line={line} />
        </div>)}
        {p.legacyAds.entries.length > 0 && <div className="line-group">
          <div className={p.legacyAds.excluded ? "line muted" : "line"}><dt>{p.legacyAds.label}<OneEntry line={p.legacyAds} />
            {p.legacyAds.excluded && <small>이미 광고센터 자료가 있어서 이 금액은 빼지 않았어요</small>}</dt>
            <dd>{p.legacyAds.excluded ? <s>{won(p.legacyAds.entries.reduce((s, e) => s + e.amount, 0))}</s> : minus(p.legacyAds.amount)}</dd></div>
          <CostLines line={p.legacyAds} />
        </div>}
        {p.fixed.length === 0 && <div className="line muted"><dt>고정지출(보험료·대출이자 등)</dt><dd>0원</dd></div>}
        <div className="line edit-costs"><dt><Link href={`/expenses?month=${p.month}`}>고정지출·외부 광고비 넣기·고치기</Link></dt><dd /></div>
      </dl>
      <div className="receipt-total">
        <span>순수익{marks(p.tentative, p.marginPartial || p.adMissingDays.length > 0)}</span>
        {p.netProfit === null ? <strong className="pending">계산 대기</strong>
          : <strong className={p.netProfit < 0 ? "loss" : undefined}>{won(p.netProfit)}</strong>}
      </div>
      {current && p.upcoming.length > 0 && <dl className="receipt-lines receipt-forecast">
        <div className="line muted"><dt>아직 안 나간 고정지출 {won(p.upcomingTotal)}
          <small>{upcomingText(p.upcoming)} · 날짜가 오면 빠져요</small></dt><dd>{minus(p.upcomingTotal)}</dd></div>
        <div className="line subtotal"><dt>월말 예상 순수익<small>지금 순수익 − 아직 안 나간 고정지출 (앞으로 팔 것은 넣지 않았어요)</small></dt>
          <dd><Amount value={p.forecastNetProfit} /></dd></div>
      </dl>}
      {p.pending.options > 0 && <Link href="/costs" className="receipt-fix">
        원가·비용 입력 필요 옵션 {p.pending.options}개의 매출 {won(p.pending.revenue)}은 마진에서 뺐어요. 넣으면 판매 마진과 순수익이 맞춰져요
      </Link>}
    </section>
  );
}

function Compare({ current, previous }: { current: MonthProfit; previous: MonthProfit | null }) {
  const ads = (p: MonthProfit) => (p.coupangAds ?? 0) + p.externalAds.amount;
  const rows: { label: string; now: number | null; before: number | null; cost?: boolean }[] = [
    { label: "매출", now: current.revenue, before: previous?.revenue ?? null },
    { label: "판매 마진", now: current.salesMargin, before: previous?.salesMargin ?? null },
    { label: "광고비(쿠팡+외부)", now: ads(current), before: previous ? ads(previous) : null, cost: true },
    { label: "고정지출", now: current.fixedTotal, before: previous?.fixedTotal ?? null, cost: true },
    { label: "순수익", now: current.netProfit, before: previous?.netProfit ?? null },
  ];
  return (
    <section className="panel" aria-labelledby="compare-title">
      <h2 id="compare-title">지난달({previous ? shortMonth(previous.month) : "자료 없음"})과 비교</h2>
      {!previous ? <p className="panel-note">지난달 자료가 없어요.</p> : <>
        <table className="profit-compare">
          <thead><tr><th scope="col">항목</th><th scope="col">{shortMonth(current.month)}</th><th scope="col">{shortMonth(previous.month)}</th><th scope="col">차이</th></tr></thead>
          <tbody>{rows.map((r) => {
            const d = change(r.now, r.before);
            const good = d === null || d === 0 ? undefined : (r.cost ? d < 0 : d > 0) ? "up" : "down";
            return <tr key={r.label}><th scope="row">{r.label}</th><td>{r.now === null ? "—" : won(r.now)}</td>
              <td>{r.before === null ? "—" : won(r.before)}</td>
              <td className={good}>{d === null ? "—" : `${d > 0 ? "+" : d < 0 ? "−" : ""}${won(Math.abs(d))}`}</td></tr>;
          })}</tbody>
        </table>
        {current.through && current.through < `${current.month}-28` && <p className="panel-note">{shortMonth(current.month)}은 {shortDay(current.through)}까지라 지난달 한 달 전체와 비교돼요.</p>}
      </>}
    </section>
  );
}

export default async function MonthlyPage({ searchParams }: Props) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;
  const params = await searchParams;
  const month = pickMonth(snapshot, params.month);
  const vat = vatView(params.vat);
  const vatLabel = vat === "ex" ? "부가세 제외(÷1.1)" : "부가세 포함";
  const href = (v: string) => `/monthly?month=${month}${v === "ex" ? "&vat=ex" : ""}`;
  const header = <PageHeader snapshot={snapshot} title={`${monthLabel(month)} 월 손익`} month={month}
    basePath={vat === "ex" ? "/monthly?vat=ex" : "/monthly"} />;

  if (!supabaseEnabled()) {
    return <main>{header}<p className="lead">월 손익은 장부 서버(Supabase)를 연결하면 볼 수 있어요. 판매비용·원가·비용 입력이 서버에 있어요.</p></main>;
  }
  // 자료를 못 읽어도(표 없음 말고 다른 문제) 화면은 열고 안내한다(일별 장부와 같이).
  let data: Awaited<ReturnType<typeof loadMonthProfit>>;
  try {
    data = await loadMonthProfit(snapshot, month, vat);
  } catch (error) {
    unstable_rethrow(error); // 로그인 이동 등 Next 내부 신호는 그대로 넘긴다
    console.error("월 손익 자료를 읽지 못함", error);
    return <main>{header}<p className="alert alert-danger" role="alert">월 손익 자료를 읽지 못했어요. 잠시 뒤 다시 열어 주세요. 계속되면 수집 상태 화면을 확인해 주세요.</p></main>;
  }
  const { current, previous } = data;
  const isCurrent = month === snapshot.today.slice(0, 7);
  // 확인할 일 알림은 이번 달을 볼 때만(지난달 화면에는 지금 할 일이 섞이지 않게)
  const attention: AttentionItem[] = isCurrent ? await loadAttention().catch((error) => {
    unstable_rethrow(error);
    console.error("확인할 일을 읽지 못함", error);
    return [];
  }) : [];

  return (
    <main className="monthly-page">
      {header}
      <AttentionPanel items={attention} />
      <nav className="vat-toggle" aria-label="부가세 기준">
        <Link href={href("in")} aria-current={vat === "in" ? "true" : undefined}>부가세 포함</Link>
        <Link href={href("ex")} aria-current={vat === "ex" ? "true" : undefined}>부가세 제외(÷1.1)</Link>
      </nav>
      {vat === "ex" && <p className="panel-note">부가세 제외는 일별 장부와 같이 모든 금액(매출·수수료·물류비·원가·광고비·고정지출)을 1.1로 나눈 어림값이에요. 보험료·대출이자처럼 부가세가 없는 금액도 함께 나눠요.</p>}
      {!data.reportsInstalled && <p className="alert alert-danger">일별 자료 저장 표가 없어 주문 기준 잠정 매출만 보여요. Supabase SQL Editor에서 daily_reports.sql을 실행해 주세요.</p>}
      {!data.recurringInstalled && <p className="alert">매달 나가는 돈(보험료·대출이자 자동 넣기)을 쓰려면 Supabase SQL Editor에서 recurring_expenses.sql을 한 번 실행해 주세요.</p>}

      <Receipt p={current} vatLabel={vatLabel} current={isCurrent} />

      <section className="panel profit-notes" aria-label="계산 안내">
        <ul>
          <li>매출은 일별 장부와 같아요. Wing 판매 파일이 없는 날은 수집된 주문 금액(<b>잠정</b>)을 써요{current.tentative ? ` (${isCurrent ? "이번 달" : "그 달"} ${current.tentativeDays}일)` : ""}.</li>
          <li>판매 마진은 원가와 판매비용을 아는 상품만 더해요. 모르는 상품은 0원으로 치지 않고 <b>원가·비용 입력 필요 매출</b>로 따로 보여요.</li>
          <li>쿠팡 광고비는 일별 장부에 올린 광고센터 보고서에서 가져와요. 비용 입력의 예전 ‘광고비’는 광고센터 광고비가 있는 달에는 빼지 않아요.</li>
          {isCurrent && <li>고정지출은 오늘까지 나간 것만 뺐어요(매달 며칠이 지난 항목, 날짜가 지난 비용). 아직 안 나간 것은 <b>월말 예상 순수익</b>에서 빼요.</li>}
          {current.waitingDays > 0 && <li>판매방식 하나의 자료가 아직 없는 날 {current.waitingDays}일이 있어요.</li>}
          {current.adMissingDays.length > 0 && <li>광고비 자료 없는 날: {current.adMissingDays.slice(0, 5).map(shortDay).join(", ")}{current.adMissingDays.length > 5 ? ` 외 ${current.adMissingDays.length - 5}일` : ""}. <Link href={`/daily?month=${month}#daily-upload`}>광고비 올리기</Link></li>}
        </ul>
        <p className="profit-links">
          <Link className="more" href={`/products?period=custom&from=${month}-01&to=${current.through ?? `${month}-01`}${vat === "ex" ? "&vat=ex" : ""}`}>이 달 상품별 손익 보기</Link>
          <a className="more" href={`/monthly/export?month=${month}${vat === "ex" ? "&vat=ex" : ""}`} download>엑셀로 내려받기</a>
        </p>
      </section>

      <Compare current={current} previous={previous} />
    </main>
  );
}
