/**
 * 개발자 검토용 샘플 업로드 파일의 열(헤더)과 값.
 *
 * 열 이름·순서는 이 파일 한 곳에만 둔다. 실제 쿠팡 파일 형식이 확인되면 여기만 고치면 된다.
 * - Wing 판매분석 옵션별 판매 엑셀(SELLER_INSIGHTS_VENDOR_ITEM_METRICS_*.xlsx): 1행 헤더, 날짜 열 없음(조회일을 화면에 입력)
 * - 광고센터 일별 광고비 CSV(간단형): 지금 장부가 읽는 형식(날짜 + 집행 광고비(원)), UTF-8 BOM
 * - 광고센터 매출성장 광고 보고서 일별 엑셀(정식 형식): 날짜(YYYYMMDD) + 43열. 지금 장부는 '캠페인 ID'가 있으면 거절한다
 *
 * 값은 seed.ts 와 같은 가짜 주문에서 만든다. 그래서 파일을 올리면 장부의 주문 기준 잠정 금액과 맞아떨어진다.
 * 다른 파일은 seed.ts 만 가져온다(샘플 파일 스크립트에서 Node로 바로 실행하기 위해).
 */
import { addDays, adReportRows, adSpend, rng, wingLines, type AdRow, type Channel, type DemoWorld, type WingLine } from "./seed.ts";

export type Cell = string | number | null;
type Column<T> = readonly [header: string, value: (row: T) => Cell];

const percent = (n: number, d: number) => (d ? `${(Math.round((n / d) * 1000) / 10).toFixed(1)}%` : "0.0%");
const traffic = (line: WingLine) => {
  const r = rng(`traffic:${line.option.vendorItemId}:${line.grossQuantity}:${line.orders}`);
  const visitors = Math.max(line.orders * r.int(12, 40), r.int(3, 30));
  return { visitors, views: Math.round(visitors * (1.2 + r.next())), cart: Math.max(line.orders, r.int(0, Math.ceil(visitors / 12))) };
};

/** Wing 판매분석 > 옵션별 판매 엑셀. 18열, 이 순서. */
export const WING_PRODUCT_COLUMNS: readonly Column<WingLine>[] = [
  ["옵션 ID", (l) => Number(l.option.vendorItemId)],
  ["옵션명", (l) => l.option.wingOptionName],
  ["등록상품ID", (l) => l.option.productId === null ? null : Number(l.option.productId)],
  ["카테고리", (l) => l.option.category],
  ["판매방식", (l) => (l.option.channel === "growth" ? "로켓그로스" : "판매자배송")],
  ["매출(원)", (l) => l.amount],
  ["주문", (l) => l.orders],
  ["판매량", (l) => l.quantity],
  ["조회", (l) => traffic(l).views],
  ["방문자", (l) => traffic(l).visitors],
  ["장바구니", (l) => traffic(l).cart],
  ["구매전환율", (l) => percent(l.orders, traffic(l).visitors)],
  ["아이템위너 비율(%)", (l) => (l.option.productId === null ? 0 : 100)],
  ["총 매출(원)", (l) => l.grossAmount],
  ["총 판매수", (l) => l.grossQuantity],
  ["총 취소 금액", (l) => l.cancelAmount],
  ["총 취소된 상품수", (l) => l.cancelQuantity],
  ["즉시 취소된 상품수", (l) => l.instantCancelQuantity],
];

type AdDay = { day: string; spend: number; impressions: number; clicks: number };
/** 광고센터 일별 광고비 CSV(간단형). 지금 장부 업로드가 읽는 열: 날짜, 집행 광고비(원) */
export const AD_DAILY_COLUMNS: readonly Column<AdDay>[] = [
  ["날짜", (d) => d.day],
  ["노출수", (d) => d.impressions],
  ["클릭수", (d) => d.clicks],
  ["집행 광고비(원)", (d) => d.spend],
];

const roas = (revenue: number, spend: number) => (spend ? `${Math.round((revenue / spend) * 100)}%` : "0%");
const direct = (r: AdRow, value: number) => (r.direct ? value : 0);
const indirect = (r: AdRow, value: number) => (r.direct ? 0 : value);
const dotted = (day: string) => day.replaceAll("-", ".");

/** 광고센터 매출성장 광고 보고서(일별, 정식 형식): 날짜 + 43열 */
export const AD_REPORT_COLUMNS: readonly Column<AdRow>[] = [
  ["날짜", (r) => Number(r.day.replaceAll("-", ""))],
  ["과금 방식", () => "CPC"],
  ["판매방식", () => "3P"],
  ["광고유형", () => "매출 성장"],
  ["캠페인 ID", (r) => r.campaignId],
  ["캠페인명", (r) => r.campaign],
  ["광고그룹", (r) => r.group],
  ["광고집행 상품명", (r) => `${r.option.product}, ${r.option.option}`],
  ["광고집행 옵션ID", (r) => Number(r.option.vendorItemId)],
  ["광고전환매출발생 상품명", (r) => (r.orders14 ? `${r.converted.product}, ${r.converted.option}` : "-")],
  ["광고전환매출발생 옵션ID", (r) => (r.orders14 ? Number(r.converted.vendorItemId) : "-")],
  ["광고 노출 지면", (r) => r.placement],
  ["키워드", (r) => r.keyword],
  ["노출수", (r) => r.impressions],
  ["클릭수", (r) => r.clicks],
  ["광고비", (r) => r.spend],
  ["클릭률", (r) => percent(r.clicks, r.impressions)],
  ["총 주문수(1일)", (r) => r.orders1],
  ["직접 주문수(1일)", (r) => direct(r, r.orders1)],
  ["간접 주문수(1일)", (r) => indirect(r, r.orders1)],
  ["총 판매수량(1일)", (r) => r.units1],
  ["직접 판매수량(1일)", (r) => direct(r, r.units1)],
  ["간접 판매수량(1일)", (r) => indirect(r, r.units1)],
  ["총 전환매출액(1일)", (r) => r.revenue1],
  ["직접 전환매출액(1일)", (r) => direct(r, r.revenue1)],
  ["간접 전환매출액(1일)", (r) => indirect(r, r.revenue1)],
  ["총 주문수(14일)", (r) => r.orders14],
  ["직접주문수(14일)", (r) => direct(r, r.orders14)],
  ["간접 주문수(14일)", (r) => indirect(r, r.orders14)],
  ["총 판매수량(14일)", (r) => r.units14],
  ["직접 판매수량(14일)", (r) => direct(r, r.units14)],
  ["간접 판매수량(14일)", (r) => indirect(r, r.units14)],
  ["총 전환매출액(14일)", (r) => r.revenue14],
  ["직접 전환매출액(14일)", (r) => direct(r, r.revenue14)],
  ["간접 전환매출액(14일)", (r) => indirect(r, r.revenue14)],
  ["총광고수익률(1일)", (r) => roas(r.revenue1, r.spend)],
  ["직접광고수익률(1일)", (r) => roas(direct(r, r.revenue1), r.spend)],
  ["간접광고수익률(1일)", (r) => roas(indirect(r, r.revenue1), r.spend)],
  ["총광고수익률(14일)", (r) => roas(r.revenue14, r.spend)],
  ["직접광고수익률(14일)", (r) => roas(direct(r, r.revenue14), r.spend)],
  ["간접광고수익률(14일)", (r) => roas(indirect(r, r.revenue14), r.spend)],
  ["캠페인 시작일", (r) => dotted(r.campaignStart)],
  ["캠페인 종료일", () => "-"],
  ["비고", () => ""],
];

export type SampleKind = "wing_products" | "wing_seller" | "wing_growth" | "ads_daily" | "ads_report";
export type SampleSheet = { kind: SampleKind; fileName: string; format: "xlsx" | "csv"; rows: Cell[][] };

const table = <T>(columns: readonly Column<T>[], rows: T[]): Cell[][] =>
  [columns.map(([header]) => header), ...rows.map((row) => columns.map(([, value]) => value(row)))];

/** Wing 하루치 판매 파일. scope 가 없으면 전체 판매방식. */
export function wingSample(world: DemoWorld, day: string, scope?: Channel): SampleSheet {
  const kind = scope === "seller" ? "wing_seller" : scope === "growth" ? "wing_growth" : "wing_products";
  const compact = day.replaceAll("-", "");
  return { kind, format: "xlsx", rows: table(WING_PRODUCT_COLUMNS, wingLines(world, day, scope)),
    fileName: `SELLER_INSIGHTS_VENDOR_ITEM_METRICS_${compact}-${compact}${scope ? `_${scope}` : ""}.xlsx` };
}

/** 최근 days 일(어제까지)의 광고비 */
function adDays(today: string, days: number): AdDay[] {
  return Array.from({ length: days }, (_, i) => addDays(today, i - days)).map((day) => {
    const r = rng(`ad-traffic:${day}`);
    const spend = adSpend(day);
    const clicks = Math.round(spend / r.int(180, 320));
    return { day, spend, clicks, impressions: clicks * r.int(60, 140) };
  });
}

export function adsDailySample(today: string, days = 14): SampleSheet {
  return { kind: "ads_daily", format: "csv", rows: table(AD_DAILY_COLUMNS, adDays(today, days)),
    fileName: `광고센터_일별광고비_${addDays(today, -days)}_${addDays(today, -1)}.csv` };
}

/** 정식 광고 보고서: 하루 광고비를 캠페인·옵션·노출 지면별 줄로 나눈다(합계는 간단형 CSV와 같다, 줄은 seed.ts adReportRows). */
export function adsReportSample(today: string, days = 14): SampleSheet {
  const rows: AdRow[] = adDays(today, days).flatMap(({ day }) => adReportRows(day, today));
  return { kind: "ads_report", format: "xlsx", rows: table(AD_REPORT_COLUMNS, rows),
    fileName: `광고센터_매출성장_광고보고서_일별_${addDays(today, -days).replaceAll("-", "")}-${addDays(today, -1).replaceAll("-", "")}.xlsx` };
}

/** CSV 글자(UTF-8 BOM 포함). 쉼표·따옴표가 있는 칸은 따옴표로 감싼다. */
export function toCsv(rows: Cell[][]): string {
  const cell = (value: Cell) => {
    const text = value === null ? "" : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return "﻿" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
