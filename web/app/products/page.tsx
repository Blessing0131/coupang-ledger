import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import NoData from "@/components/NoData";
import { getSnapshot, supabaseEnabled } from "@/lib/data";
import { shortDay, won } from "@/lib/format";
import { AD_WINDOW_NAMES, type AdWindow } from "@/lib/ad-allocation";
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
  const adWindow: AdWindow = one(params.ad) === "1d" ? "1d" : "14d";
  const query = (patch: { period?: PeriodKey; vat?: string; sort?: string; ad?: AdWindow } = {}) => {
    const key = patch.period ?? period.key;
    const parts = [`period=${key}`];
    if (key === "custom") parts.push(`from=${period.from}`, `to=${period.to}`);
    if ((patch.vat ?? vat) === "ex") parts.push("vat=ex");
    if ((patch.sort ?? sort) === "margin") parts.push("sort=margin");
    if ((patch.ad ?? adWindow) === "1d") parts.push("ad=1d");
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
    data = await loadProductProfit(snapshot, period.from, period.to, vat, sort, adWindow);
  } catch (error) {
    unstable_rethrow(error); // 로그인 이동 등 Next 내부 신호는 그대로 넘긴다
    console.error("상품별 손익 자료를 읽지 못함", error);
    return <main>{header}<p className="alert alert-danger" role="alert">상품별 손익 자료를 읽지 못했어요. 잠시 뒤 다시 열어 주세요.</p></main>;
  }
  const ads = data.ads;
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
  const adLossOptions = data.products.flatMap((p) => p.options).filter((o) => o.ad.warning === "below" || o.ad.warning === "no_margin");
  const adLosses = adLossOptions.filter((o) => !o.ad.partial).length;
  const adMaybe = adLossOptions.length - adLosses;
  const conversionOpen = data.products.some((p) => p.options.some((o) => o.ad.conversionOpen));
  const adOnly = data.products.flatMap((p) => p.options).filter((o) => o.ad.adOnly).length;
  const afterAllAds = totals.margin === null || ads.total === null ? null : totals.margin - ads.total;
  // '넣으러 가기'는 첫 번째 원가·비용 입력 필요 옵션의 판매비용 카드로 바로 간다
  const firstPending = data.products.flatMap((p) => p.options).find((o) => !o.ad.adOnly && (o.margin === null || o.pendingRevenue !== 0));
  const pendingHref = firstPending ? `/costs#option-${firstPending.vendorItemId}` : "/costs";

  return (
    <main className="products-profit-page">
      {header}
      <details className="panel period-form" open={period.key === "custom"}>
        <summary>직접 기간 {period.key === "custom" ? `· ${shortDay(period.from)} ~ ${shortDay(period.to)}` : "고르기"}</summary>
        <form method="get" action="/products" className="form-row">
          <input type="hidden" name="period" value="custom" />
          {vat === "ex" && <input type="hidden" name="vat" value="ex" />}
          {sort === "margin" && <input type="hidden" name="sort" value="margin" />}
          {adWindow === "1d" && <input type="hidden" name="ad" value="1d" />}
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
              {totals.margin === null ? "원가·비용 입력 필요" : won(totals.margin)}
              {totals.marginRate !== null && <small> {(totals.marginRate * 100).toFixed(1)}%</small>}</dd></div>
          {totals.pendingRevenue !== 0 && <div className="day-pending"><dt>원가·비용 입력 필요 매출 (마진에서 빠짐)</dt>
            <dd><Link href={pendingHref}>{won(totals.pendingRevenue)} · 넣으러 가기</Link></dd></div>}
          {data.unitemized.revenue !== 0 && <div className="day-pending"><dt>상품별 내역 없는 매출</dt>
            <dd>{won(data.unitemized.revenue)}</dd></div>}
          <div><dt>쿠팡 광고비</dt>
            <dd>{ads.total === null ? <span className="pending">광고비 자료 없음</span> : won(ads.total)}</dd></div>
          {ads.total !== null && <div><dt>쿠팡 광고비 뺀 마진{marks(totals.tentative, pending > 0 || missingSales)}</dt>
            <dd className={afterAllAds === null ? "pending" : afterAllAds < 0 ? "loss" : undefined}>{afterAllAds === null ? "원가·비용 입력 필요" : won(afterAllAds)}</dd></div>}
        </dl>
        {ads.total !== null && <p className="profit-ad-split">
          상품별로 나눈 광고비 <b>{won(ads.allocated)}</b> · 상품을 알 수 없는 광고비 <b>{won(ads.unallocated)}</b>(합계에 포함)
        </p>}
        {ads.totalOnlyDays.length > 0 && <p className="panel-note">
          {ads.totalOnlyDays.length}일은 광고비 합계만 있어(간단 CSV) 그날 광고비 전부를 ‘상품 모름’으로 뒀어요.
          광고센터 상세 보고서(일별)를 <Link href="/daily#daily-upload">일별 장부에서 올리면</Link> 상품별로 나눠요.</p>}
        {ads.hasOptions && ads.partialDays > 0 && <p className="panel-note">
          그래서 상품별 광고비·광고 후 마진·광고 손해 표시는 <b>일부 기간 기준</b>이에요(광고비는 적게, 광고 후 마진은 크게 보일 수 있어요).</p>}
        {conversionOpen && adWindow === "14d" && <p className="panel-note">
          최근 14일 안의 광고는 14일 전환매출이 아직 쌓이는 중(<b>집계 중</b>)이라 광고 손해 경고에서 뺐어요. 14일이 지나 보고서를 다시 올리면 확정돼요.</p>}
        {ads.overDays.length > 0 && <p className="alert alert-danger">
          {ads.overDays.map((d) => shortDay(d.date)).join(", ")}: 상품별 광고비 합이 그날 광고비보다 {won(ads.overDays.reduce((s, d) => s + d.excess, 0))} 많아요.
          그날 광고 보고서를 다시 올려 주세요(상품을 알 수 없는 광고비는 0원으로 뒀어요).</p>}
        {ads.noTotalDays.length > 0 && <p className="alert alert-danger">
          {ads.noTotalDays.map(shortDay).join(", ")}: 상품별 광고비는 있는데 그날 광고비 합계가 없어요. 그날 광고 보고서를 다시 올려 주세요.</p>}
        {missingSales && <p className="panel-note">상품별 합계는 <b>일부</b>예요.
          {data.unitemized.noItemDays > 0 && ` 상품별 내역이 없는 날 ${data.unitemized.noItemDays}일(요약 파일만 있음)의 매출 ${won(data.unitemized.revenue)}이 빠져 있어요. Wing 옵션별 판매 파일을 올리면 들어가요.`}
          {data.unitemized.waitingDays > 0 && ` 판매방식 하나의 자료가 아직 없는 날 ${data.unitemized.waitingDays}일이 있어요.`}</p>}
        {(losses > 0 || lows > 0 || adLosses > 0 || adMaybe > 0 || adOnly > 0) && <p className="profit-warn">
          {losses > 0 && <span className="profit-badge loss">적자 옵션 {losses}개</span>}
          {lows > 0 && <span className="profit-badge low">마진율 10% 미만 옵션 {lows}개</span>}
          {adLosses > 0 && <span className="profit-badge loss">광고할수록 손해인 옵션 {adLosses}개</span>}
          {adMaybe > 0 && <span className="profit-badge low">광고 손해 가능(일부 기간 기준) 옵션 {adMaybe}개</span>}
          {adOnly > 0 && <span className="profit-badge low">판매 없이 광고한 옵션 {adOnly}개</span>}
        </p>}
        {vat === "ex" && <p className="panel-note">부가세 제외는 모든 금액을 1.1로 나눈 어림값이에요.</p>}
        <p className="panel-note">상품별 광고비는 광고를 집행한 옵션에 붙여요. <b>손익분기 광고 수익률</b>: 광고비를 쓴 만큼 벌려면 광고 수익률이 이 값 이상이어야 해요.
          광고비를 뺀 월 순수익은 <Link href={`/monthly?month=${period.to.slice(0, 7)}`}>월 손익</Link>에서 봐요(광고비는 한 번만 빼요).</p>
        {!data.reportsInstalled && <p className="alert alert-danger">일별 자료 저장 표가 없어 주문 기준 잠정 매출만 보여요(daily_reports.sql).</p>}
      </section>

      <section className="panel" aria-labelledby="products-list-title">
        <div className="panel-head"><h2 id="products-list-title">상품 {data.products.length}개</h2>
          <a className="more" href={`/products/export?${query()}`} download>엑셀로 내려받기</a></div>
        <nav className="margin-sort" aria-label="정렬">
          <span>정렬</span>
          <Link href={`/products?${query({ sort: "revenue" })}`} aria-current={sort === "revenue" ? "true" : undefined}>매출 높은 순</Link>
          <Link href={`/products?${query({ sort: "margin" })}`} aria-current={sort === "margin" ? "true" : undefined}>마진액 낮은 순</Link>
        </nav>
        {ads.hasOptions && <nav className="margin-sort" aria-label="광고 성과 기준">
          <span>광고 성과 기준:</span>
          {(["14d", "1d"] as const).map((w) => <Link key={w} href={`/products?${query({ ad: w })}`} aria-current={adWindow === w ? "true" : undefined}>
            {AD_WINDOW_NAMES[w]}</Link>)}
        </nav>}
        <p className="margin-help">상품을 누르면 옵션(등급)별로, 옵션을 누르면 수수료·물류비·원가 내역이 보여요.</p>
        {data.products.length === 0 ? <p className="empty">이 기간에 판매된 상품이 없어요.</p> : <ProfitItems products={data.products} />}
      </section>
      <p className="panel-note">정산 기준 상품별 이익은 더보기 → 개발 중 메뉴에 있어요(숫자가 달라요).</p>
    </main>
  );
}
