import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import NoData from "@/components/NoData";
import { getSnapshot, supabaseEnabled } from "@/lib/data";
import { shortDay, won } from "@/lib/format";
import { vatView, type MarginSort } from "@/lib/margin";
import { PERIOD_NAMES, pickPeriod, productTotals, type PeriodKey } from "@/lib/profit";
import { loadProductProfit } from "@/lib/supabase/profit";
import ProfitItems from "./ProfitItems";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function ProductProfitPage({ searchParams }: Props) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;
  const params = await searchParams;
  const period = pickPeriod({ period: one(params.period), from: one(params.from), to: one(params.to) }, snapshot.today);
  const vat = vatView(one(params.vat));
  const sort: MarginSort = one(params.sort) === "margin" ? "margin" : "revenue";
  const query = (patch: { period?: PeriodKey; vat?: string; sort?: string } = {}) => {
    const key = patch.period ?? period.key;
    const parts = [`period=${key}`];
    if (key === "custom") parts.push(`from=${period.from}`, `to=${period.to}`);
    if ((patch.vat ?? vat) === "ex") parts.push("vat=ex");
    if ((patch.sort ?? sort) === "margin") parts.push("sort=margin");
    return parts.join("&");
  };
  const header = <header className="page-header"><div className="header-row"><h1>상품별 손익</h1></div>
    <nav className="months" aria-label="기간 선택">
      {(Object.keys(PERIOD_NAMES) as PeriodKey[]).filter((k) => k !== "custom").map((k) =>
        <Link key={k} href={`/products?${query({ period: k })}`} className={k === period.key ? "month active" : "month"}
          aria-current={k === period.key ? "true" : undefined}>{PERIOD_NAMES[k]}</Link>)}
    </nav>
  </header>;

  if (!supabaseEnabled()) {
    return <main>{header}<p className="lead">상품별 손익은 장부 서버(Supabase)를 연결하면 볼 수 있어요.</p></main>;
  }
  let data: Awaited<ReturnType<typeof loadProductProfit>>;
  try {
    data = await loadProductProfit(snapshot, period.from, period.to, vat, sort);
  } catch (error) {
    unstable_rethrow(error); // 로그인 이동 등 Next 내부 신호는 그대로 넘긴다
    console.error("상품별 손익 자료를 읽지 못함", error);
    return <main>{header}<p className="alert alert-danger" role="alert">상품별 손익 자료를 읽지 못했어요. 잠시 뒤 다시 열어 주세요.</p></main>;
  }
  const totals = productTotals(data.products);
  const losses = data.products.flatMap((p) => p.options).filter((o) => o.warning === "loss").length;
  const lows = data.products.flatMap((p) => p.options).filter((o) => o.warning === "low").length;
  const pending = data.products.reduce((n, p) => n + p.pendingCount, 0);
  // 상품별 내역이 없는 날(요약 파일)·판매방식 자료 대기 날은 상품별 합계에 빠진다 → '일부'
  const missingSales = data.unitemized.revenue !== 0 || data.unitemized.waitingDays > 0;
  const marks = (tentative: boolean, partial: boolean) => {
    const text = [tentative && "잠정", partial && "일부"].filter(Boolean).join("·");
    return text ? ` (${text})` : "";
  };

  return (
    <main className="products-profit-page">
      {header}
      <details className="panel period-form" open={period.key === "custom"}>
        <summary>직접 기간 {period.key === "custom" ? `· ${shortDay(period.from)} ~ ${shortDay(period.to)}` : "고르기"}</summary>
        <form method="get" action="/products" className="form-row">
          <input type="hidden" name="period" value="custom" />
          {vat === "ex" && <input type="hidden" name="vat" value="ex" />}
          {sort === "margin" && <input type="hidden" name="sort" value="margin" />}
          <label>시작일<input type="date" name="from" defaultValue={period.from} max={snapshot.today} required /></label>
          <label>마지막 날<input type="date" name="to" defaultValue={period.to} max={snapshot.today} required /></label>
          <button type="submit">보기</button>
        </form>
      </details>
      {period.note && <p className="panel-note">{period.note}</p>}

      <section className="panel" aria-labelledby="products-summary-title">
        <h2 id="products-summary-title">{shortDay(period.from)} ~ {shortDay(period.to)} · 판매일 기준</h2>
        <nav className="vat-toggle" aria-label="부가세 기준">
          <Link href={`/products?${query({ vat: "in" })}`} aria-current={vat === "in" ? "true" : undefined}>부가세 포함</Link>
          <Link href={`/products?${query({ vat: "ex" })}`} aria-current={vat === "ex" ? "true" : undefined}>부가세 제외(÷1.1)</Link>
        </nav>
        <dl className="daily-metrics">
          <div><dt>매출{marks(totals.tentative, missingSales)}</dt><dd>{won(totals.revenue)}</dd></div>
          <div className="day-margin"><dt>판매 마진{marks(totals.tentative, pending > 0 || missingSales)}</dt>
            <dd className={totals.margin === null ? "pending" : totals.margin < 0 ? "loss" : undefined}>
              {totals.margin === null ? "계산 대기" : won(totals.margin)}
              {totals.marginRate !== null && <small> {(totals.marginRate * 100).toFixed(1)}%</small>}</dd></div>
          {totals.pendingRevenue !== 0 && <div className="day-pending"><dt>마진 계산 대기 매출</dt>
            <dd><Link href="/costs">{won(totals.pendingRevenue)} · 넣으러 가기</Link></dd></div>}
          {data.unitemized.revenue !== 0 && <div className="day-pending"><dt>상품별 내역 없는 매출</dt>
            <dd>{won(data.unitemized.revenue)}</dd></div>}
        </dl>
        {missingSales && <p className="panel-note">상품별 합계는 <b>일부</b>예요.
          {data.unitemized.noItemDays > 0 && ` 상품별 내역이 없는 날 ${data.unitemized.noItemDays}일(요약 파일만 있음)의 매출 ${won(data.unitemized.revenue)}이 빠져 있어요. Wing 옵션별 판매 파일을 올리면 들어가요.`}
          {data.unitemized.waitingDays > 0 && ` 판매방식 하나의 자료가 아직 없는 날 ${data.unitemized.waitingDays}일이 있어요.`}</p>}
        {(losses > 0 || lows > 0) && <p className="profit-warn">
          {losses > 0 && <span className="profit-badge loss">적자 옵션 {losses}개</span>}
          {lows > 0 && <span className="profit-badge low">마진율 10% 미만 옵션 {lows}개</span>}
        </p>}
        {vat === "ex" && <p className="panel-note">부가세 제외는 모든 금액을 1.1로 나눈 어림값이에요.</p>}
        <p className="panel-note">광고비는 아직 상품별로 나누지 않아요(그날 합계에서만 빼요). 광고비를 뺀 월 순수익은 <Link href={`/monthly?month=${period.to.slice(0, 7)}`}>월 손익</Link>에서 봐요.</p>
        {!data.reportsInstalled && <p className="alert alert-danger">일별 자료 저장 표가 없어 주문 기준 잠정 매출만 보여요(daily_reports.sql).</p>}
      </section>

      <section className="panel" aria-labelledby="products-list-title">
        <div className="panel-head"><h2 id="products-list-title">상품 {data.products.length}개</h2>
          <a className="more" href={`/products/export?${query()}`} download>엑셀로 내려받기</a></div>
        <nav className="margin-sort" aria-label="정렬">
          <span>정렬</span>
          <Link href={`/products?${query({ sort: "revenue" })}`} aria-current={sort === "revenue" ? "true" : undefined}>매출 높은 순</Link>
          <Link href={`/products?${query({ sort: "margin" })}`} aria-current={sort === "margin" ? "true" : undefined}>마진 낮은 순</Link>
        </nav>
        <p className="margin-help">상품을 누르면 옵션(등급)별로, 옵션을 누르면 수수료·물류비·원가 내역이 보여요.</p>
        {data.products.length === 0 ? <p className="empty">이 기간에 판매된 상품이 없어요.</p> : <ProfitItems products={data.products} />}
      </section>
      <p className="panel-note">정산 기준 상품별 이익은 더보기 → 개발 중 메뉴에 있어요(숫자가 달라요).</p>
    </main>
  );
}
