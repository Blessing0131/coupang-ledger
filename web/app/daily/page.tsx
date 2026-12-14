import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { todayNeeds } from "@/lib/attention";
import AttentionPanel from "@/components/AttentionPanel";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot, pickMonth, supabaseEnabled } from "@/lib/data";
import { adReturn, dayAds } from "@/lib/ad-allocation";
import { loadDailyReports } from "@/lib/supabase/daily";
import { channelNames, dailySales, salesMetrics, salesMonthDays, salesPeriod } from "@/lib/daily-sales";
import { dayLabel, monthLabel, won } from "@/lib/format";
import { displayName, groupByProduct, marginPeriod, salesMargin, vatAmount, vatView, type MarginSort } from "@/lib/margin";
import type { AttentionItem } from "@/lib/attention";
import { EMPTY_MARGIN_DATA, marginContext, type MarginData } from "@/lib/margin-context";
import { loadAttention } from "@/lib/supabase/attention";
import { loadMarginData } from "@/lib/supabase/margin";
import { signedInClient } from "@/lib/supabase/server";
import DailyReportForm from "./DailyReportForm";
import MarginItems from "./MarginItems";
import SalesCalendar, { type CalendarMargin } from "./SalesCalendar";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function DailyPage({ searchParams }: Props) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;
  const params = await searchParams;
  const month = pickMonth(snapshot, params.month);
  const connected = supabaseEnabled();
  const vat = vatView(params.vat);
  // 확인할 일 알림은 이번 달을 볼 때만(지난달 화면에 지금 할 일이 섞이지 않게)
  const isCurrent = month === snapshot.today.slice(0, 7);
  const sort: MarginSort = params.sort === "revenue" ? "revenue" : "margin";
  // 마진 계산 자료(판매비용·수수료율·원가)는 화면마다 한 번만 읽는다. 표가 없으면 모든 줄이 '마진 계산 대기'.
  // 마진 자료를 못 읽어도(표 없음 말고 다른 문제) 일별 장부는 열리게 하고, 모든 줄을 대기로 보여 준다.
  let marginLoadFailed = false;
  const [reports, attention, marginData] = connected ? await Promise.all([
    loadDailyReports(month, snapshot.today),
    isCurrent ? loadAttention() : Promise.resolve([] as AttentionItem[]),
    signedInClient().then((db) => loadMarginData(db, month + "-01")).catch((error) => {
      unstable_rethrow(error); // 로그인 이동 등 Next 내부 신호는 그대로 넘긴다
      console.error("마진 계산 자료를 읽지 못함", error);
      marginLoadFailed = true;
      return EMPTY_MARGIN_DATA;
    }),
  ]) : [null, [] as AttentionItem[], EMPTY_MARGIN_DATA as MarginData] as const;
  const ctx = marginContext(marginData, vat);
  const days = reports === null
    ? snapshot.dailyMargins?.[month] ?? salesMonthDays(month, [])
    : salesMonthDays(month, reports);
  const calendarDays = days;
  const orders = snapshot.orderPreviews ?? {};
  const today = calendarDays.find(d=>d.date===snapshot.today);
  const current = dailySales(today,orders[snapshot.today]);
  const needs = todayNeeds(current);
  const elapsed = calendarDays.filter((day) => day.date <= snapshot.today);
  const selectedDay = elapsed.find((day) => day.date === params.day) ?? today
    ?? elapsed.findLast((day) => day.wingSales != null || day.wingByChannel || day.advertisingSpend != null || orders[day.date])
    ?? elapsed.at(-1);
  const salesTotals = salesPeriod(calendarDays, snapshot.today, orders);
  const selectedSales = dailySales(selectedDay, selectedDay ? orders[selectedDay.date] : undefined);
  const soldItems = selectedSales.items;
  const margins: Record<string, CalendarMargin> = {};
  for (const day of elapsed) {
    const sales = dailySales(day, orders[day.date]);
    const m = salesMargin(sales, day.date, ctx);
    margins[day.date] = { margin: m.margin, afterAdvertising: m.afterAdvertising, partial: m.partial, tentative: m.tentative,
      pendingCount: m.pendingCount, noItems: m.noItems, hasSales: sales.revenue !== null, advertising: m.advertising };
  }
  const marginTotals = marginPeriod(Object.values(margins));
  const selectedMargin = selectedDay ? salesMargin(selectedSales, selectedDay.date, ctx) : null;
  // 상품별 광고비는 보여 주기만 한다. 광고비 뺀 마진은 위처럼 그날 합계(selectedSales.advertising)로 한 번만 뺀다.
  const selectedAds = selectedDay ? dayAds(selectedDay.date, selectedSales.advertising, selectedDay.adItems ?? [], vat, { savedAt: selectedDay.adSavedAt }) : null;
  const soldIds = new Set(soldItems.filter((item) => item.quantity !== 0 || item.amount !== 0).map((item) => item.vendorItemId));
  const adOnlyOptions = selectedAds?.options.filter((o) => o.amount > 0 && !soldIds.has(o.vendorItemId)) ?? [];
  // 같은 옵션ID가 판매방식별로 두 줄이면 매출이 큰 줄에만 붙인다(상품별 손익과 같은 규칙)
  const adRowKey = new Map<string, string>();
  for (const item of [...soldItems].sort((a, b) => b.amount - a.amount)) {
    if (!adRowKey.has(item.vendorItemId)) adRowKey.set(item.vendorItemId, `${item.channel ?? ""}|${item.vendorItemId}`);
  }
  const adByOption = Object.fromEntries((selectedAds?.options ?? []).flatMap((o) => {
    const key = adRowKey.get(o.vendorItemId);
    return key ? [[key, { amount: o.amount, adReturn: adReturn(o), open: o.open14d }]] : [];
  }));
  const shown = (value: number | null) => (value === null ? null : vatAmount(value, vat));
  const query = (patch: { vat?: string; sort?: string } = {}) => {
    const next = { vat: patch.vat ?? vat, sort: patch.sort ?? sort };
    return (next.vat === "ex" ? "&vat=ex" : "") + (next.sort === "revenue" ? "&sort=revenue" : "");
  };
  const dayHref = (patch: { vat?: string; sort?: string }, hash = "") =>
    `/daily?month=${month}${selectedDay ? `&day=${selectedDay.date}` : ""}${query(patch)}${hash}`;
  const summaryMetrics = [
    ...salesMetrics.map(({ key, label }) => ({ key, label, ...salesTotals[key], amount: shown(salesTotals[key].amount) })),
    { key: "margin", label: "판매 마진", ...marginTotals.margin },
    { key: "marginAfterAds", label: "쿠팡 광고비 뺀 마진", ...marginTotals.afterAdvertising },
  ];
  const pendingDays = Object.values(margins).filter((m) => m.pendingCount > 0).length;
  const flags = (tentative: boolean, partial: boolean) => [tentative && "잠정", partial && "일부"].filter(Boolean).join("·");
  const dayFlags = selectedMargin && (selectedMargin.tentative || selectedMargin.partial)
    ? ` (${flags(selectedMargin.tentative, selectedMargin.partial)})` : "";
  const lastRun = snapshot.runs[0];
  const todayMargin = today ? margins[today.date] ?? null : null;
  // '원가·비용 입력 필요' 링크는 그날 첫 번째 대기 옵션의 판매비용 카드로 바로 간다
  const firstPending = selectedMargin?.rows.find((row) => row.margin === null && row.costWaiting !== "purchase")
    ?? selectedMargin?.rows.find((row) => row.margin === null);
  const pendingHref = firstPending ? (firstPending.costWaiting === "purchase" && firstPending.missing.length === 1 ? "/purchases"
    : `/costs#option-${firstPending.vendorItemId}`) : "/costs";
  const revenueSource = selectedSales.tentative ? (selectedSales.items.some((item) => item.origin === "wing") ? "Wing + 주문 기준" : "주문 기준") : "Wing";

  return (
    <main className="daily-ledger-page">
      <PageHeader snapshot={snapshot} title={`${monthLabel(month)} 일별 판매·광고 장부`} month={month} basePath={vat === "ex" ? "/daily?vat=ex" : "/daily"} />
      {today && <section className="panel today-card" aria-labelledby="today-title">
        <h2 id="today-title">오늘 · {dayLabel(today.date)}</h2>
        <dl>
          <div><dt>{current.tentative ? "매출 (주문 기준·잠정)" : "Wing 매출"}{current.waiting.length > 0 && current.revenue !== null && " · 일부"}</dt>
            <dd>{current.revenue === null ? "자료 없음" : won(shown(current.revenue)!)}</dd></div>
          <div><dt>광고비</dt><dd>{current.advertising === null ? "자료 없음" : won(shown(current.advertising)!)}</dd></div>
          <div><dt>광고비 뺀 매출{(current.tentative || current.waiting.length > 0) && current.revenue !== null && " (잠정)"}</dt>
            <dd>{current.afterAdvertising === null ? "계산 대기" : won(shown(current.afterAdvertising)!)}</dd></div>
          {todayMargin && <div><dt>쿠팡 광고비 뺀 마진{(todayMargin.tentative || todayMargin.partial) && ` (${flags(todayMargin.tentative, todayMargin.partial)})`}</dt>
            <dd className={todayMargin.afterAdvertising !== null && todayMargin.afterAdvertising < 0 ? "loss" : undefined}>
              {todayMargin.afterAdvertising === null ? (todayMargin.pendingCount > 0 ? "원가·비용 입력 필요" : "계산 대기") : won(todayMargin.afterAdvertising)}</dd></div>}
        </dl>
        {needs.length > 0 && <a className="today-action" href="#daily-upload">{needs.join(" · ")} 자료 대기 <span>{reports ? "올리기" : "보완 방법"} ›</span></a>}
        {lastRun && (["partial", "failed", "interrupted"].includes(lastRun.status) || lastRun.upload === "failed") &&
          <Link className="today-action" href="/status">{lastRun.upload === "failed" ? "장부 서버 올리기 실패" :
            lastRun.status === "partial" ? "일부 수집 실패" : "수집 실패"} · 이전 자료가 섞여 있을 수 있어요 <span>확인 ›</span></Link>}
        {attention.length > 0 && <a className="today-action" href="#attention-title">확인할 일 {attention.length}가지 <span>목록 보기 ›</span></a>}
      </section>}
      {isCurrent && <AttentionPanel items={attention} />}
      {selectedDay && <>
        <section className="panel calendar-ledger-panel" aria-label="판매와 광고비">
          <nav className="vat-toggle" aria-label="부가세 기준">
            <Link href={dayHref({ vat: "in" })} aria-current={vat === "in" ? "true" : undefined}>부가세 포함</Link>
            <Link href={dayHref({ vat: "ex" })} aria-current={vat === "ex" ? "true" : undefined}>부가세 제외(÷1.1)</Link>
          </nav>
          {vat === "ex" && <p className="panel-note">부가세 제외는 모든 금액(매출·수수료·물류비·포장비·원가·광고비)을 1.1로 나눈 어림값이에요. 원가처럼 부가세가 없는 금액도 함께 나눠요.</p>}
          <dl className="ledger-month-summary sales-month-summary" aria-label="월 합계">
            {summaryMetrics.map(({ key, label, amount, partial, tentative }) =>
              <div key={key}><dt>{label}</dt><dd className={amount !== null && amount < 0 ? "loss" : undefined}>
                {amount === null ? "—" : won(amount)}{amount !== null && (partial || tentative) && <small>{[tentative && (key === "revenue" ? "주문 기준 포함" : "잠정"), partial && "일부"].filter(Boolean).join("·")}</small>}
              </dd></div>)}
          </dl>
          <SalesCalendar month={month} days={calendarDays} selected={selectedDay.date} today={snapshot.today} orders={orders}
            margins={margins} vat={vat} query={query()} />
          {lastRun?.rocketGrowth === "failed" && <p className="panel-note">최근 로켓그로스 주문을 가져오지 못했습니다. 이전 자료로 표시하고 다음 수집 때 다시 시도합니다.</p>}
          {lastRun && ["failed", "interrupted"].includes(lastRun.status) && <p className="panel-note">최근 주문 수집이 끝나지 않았습니다. 이전에 가져온 자료를 표시합니다.</p>}
          <p className="panel-note calendar-flags-note"><b>주문 기준</b>·<b>잠정</b>: Wing 판매 파일을 올리기 전이라 수집된 주문으로 센 금액이에요.
            {" "}<b>일부</b>: 판매방식 하나(예: 로켓그로스)의 자료가 아직 없거나, 원가·비용 입력이 필요한 상품이 빠진 금액이에요.</p>
          {salesTotals.afterAdvertising.partial && <p className="panel-note">광고비 뺀 매출 합계는 매출과 광고비가 모두 있는 날짜만 더한 금액이에요.</p>}
          {marginTotals.afterAdvertising.amount !== null && marginTotals.pendingDays > 0 && <p className="panel-note">
            판매 마진에 원가·비용 입력 필요 상품(마진에서 빠짐)이 있어, 쿠팡 광고비 뺀 마진은 실제보다 낮게 보여요. 판매비용·원가를 넣으면 맞춰져요.</p>}
          {marginTotals.afterAdvertising.amount !== null && marginTotals.noAdsDays > 0 && <p className="panel-note">
            쿠팡 광고비 뺀 마진: 광고비 자료가 없는 날은 빼고 더했어요.</p>}
          {(marginTotals.margin.partial || pendingDays > 0) && <p className="panel-note">판매 마진은 판매비용과 원가를 아는 상품만 더한 금액이에요(<b>일부</b>).
            {pendingDays > 0 && <> 원가·비용 입력 필요 상품이 있는 날짜 {pendingDays}개. <Link href="/costs">판매비용·원가 넣기</Link></>}</p>}
          {marginLoadFailed && <p className="panel-note">판매비용·원가 자료를 읽지 못해 마진을 모두 원가·비용 입력 필요로 보여 줘요. 잠시 뒤 다시 열어 주세요.</p>}
          {!connected && <p className="panel-note">장부 서버를 연결하면 판매비용과 원가로 상품별 마진을 계산해요.</p>}
        </section>

        <section id="daily-items" className="panel" aria-labelledby="daily-items-title">
          <h2 id="daily-items-title">{dayLabel(selectedDay.date)} 판매 상품</h2>
          <dl className="daily-metrics sales-day-metrics">
            <div><dt>매출 <small className="source-tag">{revenueSource}</small>{selectedSales.waiting.length > 0 && <small className="source-tag">일부</small>}</dt>
              <dd>{selectedSales.revenue === null ? "매출 자료 없음" : won(shown(selectedSales.revenue)!)}</dd></div>
            <div><dt>광고비{selectedDay.advertisingSource && <small className="source-tag">{selectedDay.advertisingSource === "ads_archive" ? "엑셀 보관값"
              : selectedDay.advertisingSource === "ads_detail" ? "광고 보고서" : "광고센터 CSV"}</small>}</dt>
              <dd>{selectedSales.advertising === null ? "광고비 자료 없음" : won(shown(selectedSales.advertising)!)}</dd></div>
            <div><dt>광고비 뺀 매출{selectedSales.tentative && " (잠정)"}</dt><dd className={(selectedSales.afterAdvertising ?? 0) < 0 ? "loss" : undefined}>
              {selectedSales.afterAdvertising === null ? (selectedSales.revenue !== null && selectedSales.advertising === null ? "광고비 자료 없음" : "계산 대기")
                : won(shown(selectedSales.afterAdvertising)!)}
            </dd></div>
            {selectedMargin && <>
              <div className="day-margin"><dt>판매 마진{dayFlags}</dt>
                <dd className={selectedMargin.margin === null ? "pending" : selectedMargin.margin < 0 ? "loss" : undefined}>
                  {selectedMargin.margin === null ? (selectedMargin.noItems ? "상품별 파일 필요" : selectedSales.revenue === null ? "매출 자료 없음" : "원가·비용 입력 필요") : won(selectedMargin.margin)}
                  {selectedMargin.marginRate !== null && <small> {selectedMargin.partial ? "계산된 상품 기준 " : ""}{(selectedMargin.marginRate * 100).toFixed(1)}%</small>}
                </dd></div>
              <div className="day-margin"><dt>쿠팡 광고비 뺀 마진{dayFlags}</dt>
                <dd className={selectedMargin.afterAdvertising === null ? "pending" : selectedMargin.afterAdvertising < 0 ? "loss" : undefined}>
                  {selectedMargin.afterAdvertising === null
                    ? (selectedMargin.margin !== null && selectedMargin.advertising === null ? "광고비 자료 없음" : selectedMargin.margin === null && selectedMargin.pendingCount > 0 ? "원가·비용 입력 필요" : "—")
                    : won(selectedMargin.afterAdvertising)}
                </dd></div>
              {selectedMargin.pendingCount > 0 && <div className="day-pending"><dt>원가·비용 입력 필요 (마진에서 빠짐)</dt>
                <dd><Link href={pendingHref}>{selectedMargin.pendingCount}개 · 넣으러 가기</Link></dd></div>}
            </>}
          </dl>
          {selectedAds && selectedAds.options.length > 0 && <p className="panel-note">
            광고비 중 상품별로 나눈 광고비 {won(selectedAds.allocated)}
            {selectedAds.unallocated !== null && <> · 상품을 알 수 없는 광고비 {won(selectedAds.unallocated)}(합계에 포함)</>}. 쿠팡 광고비 뺀 마진은 그날 합계로 한 번만 뺐어요.
            {adOnlyOptions.length > 0 && <> 판매 없이 광고한 옵션: {adOnlyOptions.map((o) => `${displayName(o.name) || `옵션 ${o.vendorItemId}`} ${won(o.amount)}`).join(", ")}.</>}</p>}
          {selectedAds?.status === "over" && <p className="alert alert-danger">상품별 광고비 합이 그날 광고비보다 {won(selectedAds.excess)} 많아요. 그날 광고 보고서를 다시 올려 주세요.</p>}
          {selectedAds?.status === "no_total" && <p className="alert alert-danger">상품별 광고비는 있는데 그날 광고비 합계가 없어요. 그날 광고 보고서를 다시 올려 주세요.</p>}
          {selectedDay.advertisingCsvIgnored && <p className="panel-note">이 날은 광고센터 일별 광고 보고서 값을 썼어요. 같은 날 올린 화면 CSV 광고비는 더하지 않았어요.</p>}
          {selectedSales.tentative && <p className="panel-note">‘주문 기준 잠정’은 수집된 주문입니다. Wing 파일을 올리면 해당 판매방식의 금액과 수량이 Wing 기준으로 바뀝니다.</p>}
          {selectedSales.waiting.length > 0 && <p className="panel-note">{selectedSales.waiting.map((channel) => channelNames[channel]).join(" · ")} 자료 대기.
            {selectedSales.waiting.includes("growth") && " 로켓그로스 주문은 출고 뒤에 조회됩니다."}</p>}
          {selectedSales.needsNewFullReport && <p className="panel-note">이전에 올린 자료에 판매방식별 내역이 없습니다. Wing 전체 판매방식 파일을 다시 올려 주세요.</p>}
          {soldItems.some((item) => (item.cancelAmount ?? 0) !== 0 || (item.cancelQuantity ?? 0) !== 0) && <p className="panel-note">
            취소 반영 여부 확인 전: Wing 파일에 취소 금액이 있어요. 금액은 파일의 매출(원) 그대로이고, 취소가 이미 빠진 값인지는 확인 중이에요.</p>}
          {soldItems.length > 0 && selectedMargin ? <MarginItems groups={groupByProduct(selectedMargin.rows, sort)} ads={adByOption}
            sort={sort} sortHref={(next) => dayHref({ sort: next }, "#daily-items")}
            totals={{ quantity: selectedSales.quantity, revenue: shown(selectedSales.revenue), margin: selectedMargin.margin,
              partial: selectedMargin.partial, tentative: selectedMargin.tentative }} /> : <p className="panel-note">{selectedDay.wingSource === "wing_products"
            ? "이 날짜의 Wing 판매 파일에 상품 내역이 없습니다."
            : "이 날짜의 Wing 상품별 판매 파일을 올리면 상품과 옵션을 볼 수 있습니다."}</p>}
        </section>
      </>}
      {reports !== null ? <DailyReportForm /> : <section id="daily-upload" className="panel">
        <h2>판매·광고 자료 보완</h2>
        <p>{connected ? "장부 서버에 일별 자료 저장 표가 필요해요. daily_reports.sql 설치를 확인해 주세요." :
          "파일 모드에서는 자료를 저장할 수 없어요. 장부 서버를 연결한 뒤 일별에서 Wing 상품별 판매 엑셀과 광고센터 일별 CSV를 올려 주세요."}</p>
        <Link href="/status" className="inline-link">연결 상태 확인</Link>
      </section>}
    </main>
  );
}
