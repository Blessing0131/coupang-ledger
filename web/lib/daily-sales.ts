import type { AdProductItem, AdProductsReport, DailyOrderPreviews, OrderChannel, RawDailyReport, ReportSaleItem } from "./daily-reports";

export type SalesDay = {
  date: string;
  wingSales: number | null;
  wingQuantity?: number | null;
  wingItems?: ReportSaleItem[];
  wingSavedAt?: string;
  wingByChannel?: Partial<Record<OrderChannel, RawDailyReport>>;
  wingSource?: "wing_products" | "wing_summary";
  advertisingSpend: number | null;
  /** ads_detail: 광고센터 일별 상세 보고서(매출성장 ads_pa + 신규 구매 고객 확보 ads_nca 합) */
  advertisingSource?: "ads_growth" | "ads_archive" | "ads_detail";
  /** 상세 보고서가 있어 같은 날의 예전 화면 CSV(ads_growth)·보관값은 쓰지 않았음 */
  advertisingCsvIgnored?: boolean;
  /** 광고센터 상세 보고서의 광고집행 옵션별 광고비(ads_products_pa + ads_products_nca 줄). 나누기는 ad-allocation.ts */
  adItems?: AdProductItem[];
  /** 그날 매출성장 광고(없으면 신규 구매 고객 확보) 상품별 보고서를 올린 시각. 14일 전환매출이 집계 중인지 볼 때 쓴다 */
  adSavedAt?: string;
};

export function mondayCalendarWeeks<T extends { date: string }>(month: string, days: T[]) {
  const [year, number] = month.split("-").map(Number);
  const offset = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const byDate = new Map(days.map((day) => [day.date, day]));
  return Array.from({ length: Math.ceil((length + offset) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const dayNumber = week * 7 + column - offset + 1;
      if (dayNumber < 1 || dayNumber > length) return null;
      const date = `${month}-${String(dayNumber).padStart(2, "0")}`;
      return { date, dayNumber, report: byDate.get(date) };
    }));
}

export const channelNames = { seller: "판매자배송", growth: "로켓그로스" } as const;
const channels = ["seller", "growth"] as const;
type SaleOrigin = "wing" | "order";
type SalesPart = { channel?: OrderChannel; origin: SaleOrigin; amount: number; quantity: number | null; items: ReportSaleItem[] };

export const salesMetrics = [
  { key: "revenue", label: "매출", row: "sales" },
  { key: "advertising", label: "광고비", row: "advertising" },
  { key: "afterAdvertising", label: "광고비 뺀 매출", row: "final" },
] as const;

/**
 * 휴대폰 달력 칸에 들어가는 짧은 금액: 186,100 → "18.6만", 1,063,200 → "106만", 8,464 → "8,464", −11,558 → "−1.2만".
 * 정확한 금액은 날짜 상세에서 보여 준다.
 */
export function shortAmount(value: number) {
  const abs = Math.abs(Math.round(value));
  const sign = value < 0 && abs > 0 ? "−" : "";
  if (abs >= 1_000_000) return `${sign}${Math.round(abs / 10_000).toLocaleString("ko-KR")}만`;
  if (abs >= 10_000) return `${sign}${String(Math.round(abs / 1_000) / 10).replace(/\.0$/, "")}만`;
  return `${sign}${abs.toLocaleString("ko-KR")}`;
}

/** 이번 달이면 오늘 이후의 빈 주는 그리지 않는다(지난달은 모두) */
export function visibleWeeks<W extends ({ date: string } | null)[]>(weeks: W[], today: string): W[] {
  return weeks.filter((week) => week.some((day) => day !== null && day.date <= today));
}

const SAVED_KIND: Record<string, string> = {
  wing_products: "Wing 판매 자료", wing_seller: "Wing 판매자배송 판매 자료", wing_growth: "Wing 로켓그로스 판매 자료",
  wing_summary: "Wing 판매 자료", ads_growth: "광고비", ads_pa: "광고비", ads_nca: "광고비",
  ads_products_pa: "광고비", ads_products_nca: "광고비", ads_archive: "광고비", ads_archive_month: "월 광고비",
};

/**
 * 자료 올리기 결과 문구: "14일치(11/29~12/12) 광고비를 저장했어요." 하루면 "12월 12일 (토) Wing 판매 자료를 저장했어요."
 * (daily-reports.ts 의 savedReportMessage 대신 일별 화면에서 쓴다. 날짜 범위를 함께 보여 준다)
 */
export function uploadSavedMessage(rows: { report_date: string; source: string; sales_items?: unknown }[], dayLabel: (day: string) => string,
  fileNameDay?: string | null) {
  const kinds = [...new Set(rows.map((r) => SAVED_KIND[r.source] ?? "자료"))];
  const kind = kinds.length === 1 ? kinds[0] : "자료";
  const days = [...new Set(rows.map((r) => r.report_date))].sort();
  const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
  const products = rows.some((r) => r.source.startsWith("ads_products") && Array.isArray(r.sales_items) && r.sales_items.length > 0)
    ? " 광고한 상품별 광고비도 함께 저장했어요." : "";
  const fromName = fileNameDay ? `파일 이름의 날짜 ${fileNameDay}로 저장했어요. 날짜가 틀리면 조회일을 넣고 다시 올려 주세요. ` : "";
  const monthly = rows.length > 0 && rows.every((r) => r.source === "ads_archive_month");
  if (!days.length) return `${fromName}저장할 자료가 없었어요.`;
  if (monthly) return `${fromName}${days.length}개월치(${days[0].slice(0, 7)}~${days.at(-1)!.slice(0, 7)}) ${kind}${josa(kind, "을/를")} 저장했어요.`;
  if (days.length === 1) return `${fromName}${dayLabel(days[0])} ${kind}${josa(kind, "을/를")} 저장했어요.${products}`;
  return `${fromName}${days.length}일치(${md(days[0])}~${md(days.at(-1)!)}) ${kind}${josa(kind, "을/를")} 저장했어요.${products}`;
}

const DIGIT_FINAL = [true, true, false, true, false, false, true, true, true, false]; // 영 일 이 삼 사 오 육 칠 팔 구
const DIGIT_RIEUL = [false, true, false, false, false, false, false, true, true, false];

/**
 * 받침에 맞는 조사: josa("자동차 보험", "은/는") → "은", josa("대출", "이/가") → "이".
 * 끝 글자가 한글·숫자가 아니면 "은(는)"처럼 둘 다 적는다. "으로/로"는 ㄹ 받침이면 "로".
 */
export function josa(word: string, pair: "은/는" | "이/가" | "을/를" | "과/와" | "으로/로") {
  const [withFinal, withoutFinal] = pair.split("/");
  const last = String(word).trim().replace(/[\s)\]'"’”]+$/, "").slice(-1);
  let final: boolean | null = null;
  let rieul = false;
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code < 11172) {
    final = code % 28 !== 0;
    rieul = code % 28 === 8;
  } else if (/\d/.test(last)) {
    final = DIGIT_FINAL[Number(last)];
    rieul = DIGIT_RIEUL[Number(last)];
  }
  if (final === null) return `${withFinal}(${withoutFinal})`;
  if (pair === "으로/로" && rieul) return withoutFinal;
  return final ? withFinal : withoutFinal;
}

function itemTotals(items: ReportSaleItem[]) {
  return items.reduce((total, item) => ({ amount: total.amount + item.amount, quantity: total.quantity + item.quantity }),
    { amount: 0, quantity: 0 });
}

export function dailySales(day?: SalesDay, orders?: DailyOrderPreviews[string]) {
  const full = day?.wingSales ?? null;
  const fullItems = day?.wingItems ?? [];
  const canSplit = day?.wingSource === "wing_products" && (fullItems.length > 0 || full === 0)
    && fullItems.every((item) => item.channel);
  const parts: SalesPart[] = [];
  const waiting: OrderChannel[] = [];
  if (full !== null && !canSplit) {
    parts.push({ origin: "wing", amount: full, quantity: day?.wingQuantity ?? null, items: fullItems });
  } else {
    for (const channel of channels) {
      const report = day?.wingByChannel?.[channel];
      const useScoped = report && (full === null || Date.parse(report.saved_at ?? "") > (Date.parse(day?.wingSavedAt ?? "") || 0));
      if (report && useScoped) {
        parts.push({ origin: "wing", channel, amount: Number(report.amount), quantity: Number(report.quantity), items: report.sales_items ?? [] });
      } else if (full !== null) {
        const items = fullItems.filter((item) => item.channel === channel);
        parts.push({ origin: "wing", channel, ...itemTotals(items), items });
      } else {
        const items = orders?.[channel];
        if (items?.length) parts.push({ origin: "order", channel, ...itemTotals(items), items });
        else waiting.push(channel);
      }
    }
  }
  const revenue = parts.length ? parts.reduce((sum, part) => sum + part.amount, 0) : null;
  const advertising = day?.advertisingSpend ?? null;
  return {
    revenue, advertising, afterAdvertising: revenue === null || advertising === null ? null : revenue - advertising,
    quantity: parts.length && parts.every((part) => part.quantity !== null) ? parts.reduce((sum, part) => sum + (part.quantity ?? 0), 0) : null,
    tentative: parts.some((part) => part.origin === "order"), waiting,
    needsNewFullReport: full !== null && !canSplit && Boolean(day?.wingByChannel),
    items: parts.flatMap((part) => part.items.map((item) => ({ ...item, origin: part.origin }))),
  };
}

export function salesPeriod(days: SalesDay[], through: string, orders: DailyOrderPreviews = {}) {
  const elapsed = days.filter((day) => day.date <= through).map((day) => dailySales(day, orders[day.date]));
  return Object.fromEntries(salesMetrics.map(({ key }) => {
    const known = elapsed.flatMap((day) => day[key] === null ? [] : [day[key]]);
    return [key, {
      amount: known.length ? known.reduce((sum, amount) => sum + amount, 0) : null,
      partial: known.length < elapsed.length || (key !== "advertising" && elapsed.some((day) => day[key] !== null && day.waiting.length > 0)),
      tentative: key !== "advertising" && elapsed.some((day) => day[key] !== null && day.tentative),
    }];
  })) as Record<(typeof salesMetrics)[number]["key"], { amount: number | null; partial: boolean; tentative: boolean }>;
}

export function salesMonthDays(month: string, reports: (RawDailyReport | AdProductsReport)[]): SalesDay[] {
  const [year, monthNumber] = month.split("-").map(Number);
  const length = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const adProducts = new Map<string, AdProductItem[]>();
  const adSaved = new Map<string, string>();
  const bySourceAndDate = new Map<string, RawDailyReport>();
  for (const report of reports) {
    if (report.source === "ads_products_pa" || report.source === "ads_products_nca") {
      const items = Array.isArray(report.sales_items) ? report.sales_items as AdProductItem[] : [];
      adProducts.set(report.report_date, [...(adProducts.get(report.report_date) ?? []), ...items]);
      if (report.saved_at && (report.source === "ads_products_pa" || !adSaved.has(report.report_date))) adSaved.set(report.report_date, report.saved_at);
    } else {
      bySourceAndDate.set(report.source + "|" + report.report_date, report as RawDailyReport);
    }
  }
  return Array.from({ length }, (_, index) => {
    const date = month + "-" + String(index + 1).padStart(2, "0");
    const get = (source: RawDailyReport["source"]) => bySourceAndDate.get(source + "|" + date);
    const products = get("wing_products");
    const summary = get("wing_summary");
    const sellerReport = get("wing_seller");
    const growthReport = get("wing_growth");
    const growth = get("ads_growth");
    const archive = get("ads_archive");
    const pa = get("ads_pa");
    const nca = get("ads_nca");
    // 상세 보고서가 하나라도 있으면 그 합만 쓴다(화면 CSV를 더하면 광고비를 두 번 뺀다).
    const detailed = pa || nca ? Number(pa?.amount ?? 0) + Number(nca?.amount ?? 0) : null;
    const sales = products ?? summary;
    const ads = growth ?? archive;
    return {
      date,
      wingSales: sales ? Number(sales.amount) : null,
      wingQuantity: sales?.quantity ?? null,
      wingItems: products?.sales_items ?? [],
      wingSavedAt: sales?.saved_at,
      wingByChannel: sellerReport || growthReport ? { seller: sellerReport, growth: growthReport } : undefined,
      wingSource: products ? "wing_products" : summary ? "wing_summary" : undefined,
      advertisingSpend: detailed ?? (ads ? Number(ads.amount) : null),
      advertisingSource: detailed !== null ? "ads_detail" : growth ? "ads_growth" : archive ? "ads_archive" : undefined,
      ...(detailed !== null && (growth || archive) && { advertisingCsvIgnored: true }),
      ...(adProducts.has(date) && { adItems: adProducts.get(date) }),
      ...(adSaved.has(date) && { adSavedAt: adSaved.get(date) }),
    };
  });
}
