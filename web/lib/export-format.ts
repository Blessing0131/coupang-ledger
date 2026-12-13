/**
 * 엑셀 내려받기의 시트 이름·열 이름·열 순서를 한곳에 둔다.
 * 사용자 엑셀 장부 원본을 받으면 이 파일만 고쳐서 열 이름·순서를 맞춘다(지금은 월 손익 영수증 순서).
 * 금액은 화면과 같은 부가세 기준(포함, 또는 ÷1.1 어림값). 빼는 금액(수수료·원가·광고비·고정지출)도 양수로 적는다.
 * 계산은 하지 않는다(profit.ts 결과를 표로 옮기기만).
 */
import type { PeriodAds } from "./ad-allocation";
import { displayName } from "./margin.ts";
import type { MonthProfit, OptionProfit, ProductProfit } from "./profit";
import { categoryLabel } from "./profit.ts";
import { GRADE_NAMES } from "./unit-cost.ts";
import type { XlsxCell, XlsxSheet } from "./xlsx";

export const MONTH_SHEET_NAME = "월 손익";
export const PRODUCT_SHEET_NAME = "상품별 손익";
export const COST_SHEET_NAME = "비용 내역";

const VAT_NAMES = { in: "부가세 포함", ex: "부가세 제외(÷1.1 어림값)" } as const;
const CHANNEL_NAMES = { seller: "판매자배송", growth: "로켓그로스" } as const;
const pct = (rate: number | null) => (rate === null ? null : Math.round(rate * 1000) / 10);
/** 차이. 소수(마진율)는 소수 첫째 자리로 반올림해 30.6 − 33.7 = −3.1000000000000014 같은 값을 막는다 */
const diff = (a: number | null, b: number | null | undefined) =>
  (a === null || b === null || b === undefined ? null : Math.round((a - b) * 10) / 10);
const monthLabel = (month: string) => `${month.slice(0, 4)}년 ${Number(month.slice(5, 7))}월`;

/** 월 손익 줄 순서(영수증 순서). value 는 그 달 값, null 이면 빈칸 */
export const MONTH_ROWS: { label: string; value: (p: MonthProfit) => number | null; memo?: (p: MonthProfit) => string }[] = [
  { label: "매출", value: (p) => p.revenue,
    memo: (p) => [p.tentative && `주문 기준 잠정 ${p.tentativeDays}일 포함`, p.waitingDays > 0 && `판매방식 자료 대기 ${p.waitingDays}일`].filter(Boolean).join(", ") },
  { label: "원가·비용 입력 필요 매출(마진에서 빠짐)", value: (p) => p.pending.revenue,
    memo: (p) => [p.pending.options > 0 && `원가·판매비용 없는 옵션 ${p.pending.options}개`, p.pending.noItemDays > 0 && `상품별 파일 없는 날 ${p.pending.noItemDays}일`]
      .filter(Boolean).join(", ") || "" },
  { label: "마진 계산한 매출", value: (p) => p.knownRevenue },
  { label: "판매수수료", value: (p) => p.fee },
  { label: "배송·물류비·포장비", value: (p) => p.logistics },
  { label: "매입원가", value: (p) => p.cost },
  { label: "판매 마진", value: (p) => p.salesMargin, memo: (p) => (p.marginPartial ? "일부(원가·비용 입력 필요 매출 제외)" : "") },
  { label: "판매 마진율(%)", value: (p) => pct(p.marginRate) },
  { label: "쿠팡 광고비", value: (p) => p.coupangAds,
    memo: (p) => [p.coupangAds === null ? "광고비 자료 없음" : p.adMissingDays.length ? `광고비 자료 없는 날 ${p.adMissingDays.length}일` : "",
      p.coupangAds !== null && p.adSplit.hasOptions ? `상품별로 나눈 광고비 ${p.adSplit.allocated}원 · 상품을 알 수 없는 광고비 ${p.adSplit.unallocated}원(합계에 포함)` : ""].filter(Boolean).join(", ") },
  { label: "외부 광고비", value: (p) => p.externalAds.amount },
];

export function monthSheet(current: MonthProfit, previous: MonthProfit | null): XlsxSheet {
  const rows: XlsxCell[][] = [["항목", monthLabel(current.month), previous ? monthLabel(previous.month) : "지난달", "지난달 대비", "메모"]];
  for (const row of MONTH_ROWS) {
    const value = row.value(current);
    const before = previous ? row.value(previous) : null;
    rows.push([row.label, value, before, diff(value, before), row.memo?.(current) ?? ""]);
  }
  const categories = [...new Set([...current.fixed, ...(previous?.fixed ?? [])].map((l) => l.category))];
  for (const category of categories) {
    const now = current.fixed.find((l) => l.category === category)?.amount ?? 0;
    const before = previous ? previous.fixed.find((l) => l.category === category)?.amount ?? 0 : null;
    const auto = current.fixed.find((l) => l.category === category)?.entries.filter((e) => e.source === "recurring" && e.status === "counted").length ?? 0;
    rows.push([`고정지출: ${categoryLabel(category)}`, now, before, diff(now, before), auto ? `매달 나가는 돈 ${auto}건 포함` : ""]);
  }
  const legacy = (p: MonthProfit | null) => (p && !p.legacyAds.excluded ? p.legacyAds.amount : 0);
  if (current.legacyAds.entries.length || previous?.legacyAds.entries.length) {
    rows.push([`고정지출: ${categoryLabel("광고비")}`, legacy(current), previous ? legacy(previous) : null, previous ? legacy(current) - legacy(previous) : null,
      current.legacyAds.excluded ? `이미 광고센터 자료가 있어서 이 금액은 빼지 않았어요(입력 ${current.legacyAds.entries.reduce((s, e) => s + e.amount, 0)}원)` : ""]);
  }
  rows.push(["고정지출 합계", current.fixedTotal, previous?.fixedTotal ?? null, diff(current.fixedTotal, previous?.fixedTotal),
    current.upcoming.length ? "오늘까지 나간 것만" : ""]);
  rows.push(["순수익", current.netProfit, previous?.netProfit ?? null, diff(current.netProfit, previous?.netProfit),
    current.netProfit === null ? "판매 마진 계산 대기(원가·비용 입력 필요)" : current.marginPartial || current.adMissingDays.length ? "일부 자료로 계산" : ""]);
  if (current.upcoming.length) {
    // 이번 달: 아직 날짜가 안 온 고정지출과 월말 예상 순수익(화면과 같음)
    rows.push(["아직 안 나간 고정지출", current.upcomingTotal, null, null,
      current.upcoming.map((e) => `${e.dueDay ? `${e.dueDay}일 ` : ""}${e.name} ${e.amount.toLocaleString("ko-KR")}원`).join(", ")]);
    rows.push(["월말 예상 순수익", current.forecastNetProfit, null, null, "순수익 − 아직 안 나간 고정지출"]);
  }
  rows.push([]);
  rows.push(["기준", `판매일 기준 매출, ${VAT_NAMES[current.vat]}${current.through ? `, ${current.through}까지` : ""}`]);
  return { name: MONTH_SHEET_NAME, rows, widths: [26, 16, 16, 14, 44] };
}

const STATUS_NAMES = { counted: "뺌", replaced: "직접 입력한 금액을 대신 씀", ads_data: "이미 광고센터 자료가 있어서 빼지 않음",
  upcoming: "아직 안 나감(월말 예상에서만 뺌)" } as const;

/** 월 손익의 비용 내역(직접 입력·매달 나가는 돈) */
export function costSheet(current: MonthProfit): XlsxSheet {
  const lines = [current.externalAds, ...current.fixed, current.legacyAds];
  const rows: XlsxCell[][] = [["항목", "이름·메모", "날짜", "금액", "구분", "계산"]];
  for (const line of lines) {
    for (const e of line.entries) {
      rows.push([line.label, e.name, e.date ?? (e.dayOfMonth ? `매달 ${e.dayOfMonth}일` : "매달"), e.amount,
        e.source === "recurring" ? "매달 나가는 돈" : e.replacesRecurring ? "직접 입력(매달 항목 대신)" : "직접 입력", STATUS_NAMES[e.status]]);
    }
  }
  return { name: COST_SHEET_NAME, rows, widths: [24, 28, 14, 14, 24, 30] };
}

/**
 * 상품별 손익 열(옵션 한 줄). 광고비는 광고집행 옵션 기준(단계 5), 상품별 광고 자료가 없는 기간은 빈칸.
 * 광고 후 마진 = 판매 마진 − 광고비, 손익분기 광고 수익률 = 1 ÷ 광고 전 마진율(마진율이 0 이하면 빈칸).
 */
export const PRODUCT_COLUMNS: { header: string; width: number; value: (o: OptionProfit, p: ProductProfit) => XlsxCell }[] = [
  { header: "상품", width: 30, value: (_, p) => displayName(p.name) },
  { header: "옵션", width: 28, value: (o) => displayName(o.name) },
  { header: "옵션ID", width: 14, value: (o) => o.vendorItemId },
  { header: "판매방식", width: 11, value: (o) => (o.channel ? CHANNEL_NAMES[o.channel] : "") },
  { header: "등급", width: 8, value: (o) => (o.grade && o.grade !== "new" ? GRADE_NAMES[o.grade] : o.resale ? "반품 재판매" : "") },
  { header: "수량", width: 8, value: (o) => o.quantity },
  { header: "매출", width: 14, value: (o) => o.revenue },
  { header: "판매수수료", width: 12, value: (o) => (o.margin === null ? null : o.fee) },
  { header: "배송·물류비·포장비", width: 16, value: (o) => (o.margin === null ? null : o.logistics) },
  { header: "매입원가", width: 13, value: (o) => (o.margin === null ? null : o.cost) },
  { header: "판매 마진", width: 13, value: (o) => o.margin },
  { header: "마진율(%)", width: 10, value: (o) => pct(o.marginRate) },
  { header: "원가·비용 입력 필요 매출", width: 18, value: (o) => o.pendingRevenue || null },
  { header: "광고비", width: 12, value: (o) => o.advertising },
  { header: "광고 전환매출(14일)", width: 16, value: (o) => o.ad.revenue14d },
  { header: "광고 수익률 14일(%)", width: 15, value: (o) => pct(o.ad.return14d) },
  { header: "광고 수익률 1일(%)", width: 14, value: (o) => pct(o.ad.return1d) },
  { header: "광고 후 마진", width: 13, value: (o) => o.ad.afterAds },
  { header: "손익분기 광고 수익률(%)", width: 18, value: (o) => pct(o.ad.breakEven) },
  { header: "확인", width: 26, value: (o) => [o.warning === "loss" ? "적자" : o.warning === "low" ? "마진율 10% 미만" : "",
    o.ad.adOnly ? "" : o.margin === null ? "원가·비용 입력 필요" : o.pendingRevenue ? "일부 원가·비용 입력 필요" : "", o.tentative ? "주문 기준 잠정 포함" : "",
    (o.ad.warning === "below" ? "광고 수익률이 손익분기보다 낮음" : o.ad.warning === "no_margin" ? "마진 없이 광고" : o.ad.warning === "no_sales" ? "판매 없이 광고" : "")
      + (o.ad.partial && (o.ad.warning === "below" || o.ad.warning === "no_margin") ? "(일부 기간 기준)" : ""),
    o.ad.partial ? `광고 값은 일부 기간 기준(광고비 합계만 있는 날 ${o.ad.partialDays}일 빠짐)` : "",
    o.ad.conversionOpen ? "14일 전환매출 집계 중" : "",
  ].filter(Boolean).join(", ") },
];

/**
 * note: 상품별 합계가 일부일 때의 안내(상품별 내역 없는 매출 등). 있으면 '확인' 줄로 붙인다.
 * ads: 기간 광고비의 상품별·미배분 나누기(ad-allocation.ts periodAds). 있으면 광고비 합계·나눈 광고비·미배분 줄을 붙인다.
 */
export function productSheet(products: ProductProfit[], label: string, note?: string, ads?: PeriodAds): XlsxSheet {
  const rows: XlsxCell[][] = [PRODUCT_COLUMNS.map((c) => c.header)];
  for (const product of products) for (const option of product.options) rows.push(PRODUCT_COLUMNS.map((c) => c.value(option, product)));
  rows.push([]);
  rows.push(["기간", label]);
  if (note) rows.push(["확인", note]);
  if (ads && ads.total !== null) {
    rows.push(["쿠팡 광고비(기간 합계)", ads.total]);
    rows.push(["상품별로 나눈 광고비", ads.allocated]);
    rows.push(["상품을 알 수 없는 광고비(합계에 포함)", ads.unallocated, ads.totalOnlyDays.length ? `광고비 합계만 있는 날 ${ads.totalOnlyDays.length}일 포함` : ""]);
    if (ads.overDays.length) rows.push(["확인 필요", `상품별 광고비가 그날 광고비보다 많은 날 ${ads.overDays.map((d) => d.date).join(", ")}`]);
  }
  return { name: PRODUCT_SHEET_NAME, rows, widths: PRODUCT_COLUMNS.map((c) => c.width) };
}

/** 상품별 손익에 빠진 매출 안내(없으면 undefined) */
export function unitemizedNote(u: { revenue: number; noItemDays: number; waitingDays: number }) {
  const parts = [
    u.noItemDays > 0 && `상품별 내역이 없는 날 ${u.noItemDays}일의 매출 ${u.revenue.toLocaleString("ko-KR")}원은 빠져 있음`,
    u.waitingDays > 0 && `판매방식 자료 대기 ${u.waitingDays}일`,
  ].filter(Boolean);
  return parts.length ? `일부: ${parts.join(", ")}` : undefined;
}

export function exportFileName(kind: "month" | "products", label: string) {
  return `쿠팡장부_${kind === "month" ? "월손익" : "상품별손익"}_${label}.xlsx`;
}
