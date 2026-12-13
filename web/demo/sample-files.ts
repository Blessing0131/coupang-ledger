/**
 * 개발자 검토용 샘플 업로드 파일의 열(헤더)과 값.
 *
 * 열 이름·순서는 이 파일 한 곳에만 둔다. 실제 쿠팡 파일 형식이 확인되면 여기만 고치면 된다.
 * - Wing 판매분석 옵션별 판매 엑셀(SELLER_INSIGHTS_VENDOR_ITEM_METRICS_*.xlsx): 1행 헤더, 날짜 열 없음(조회일을 화면에 입력)
 * - 광고센터 일별 광고비 CSV(간단형): 지금 장부가 읽는 형식(날짜 + 집행 광고비(원)), UTF-8 BOM
 * - 광고센터 매출성장 광고 보고서 일별 엑셀(정식 형식): 날짜(YYYYMMDD) + 43열. 광고집행 옵션ID별 광고비까지 읽는다
 * - 로켓그로스 정산 리포트 두 종류(web/lib/rg-settlement.ts 가 읽는 형식, docs/reference/coupang-formats.md 3절)
 *   · 판매 수수료 리포트(CATEGORY_TR): 안내 2줄 + 3행 머리글
 *   · 입출고비/배송비 리포트(WAREHOUSING_SHIPPING): 시트 '입출고비'·'배송비', 안내 6줄 + 7~8행 두 줄 병합 머리글
 *
 * - 남해운송 주문 엑셀(추정 형식): 머리글은 web/lib/namhae-format.ts 의 NAMHAE_SAMPLE_HEADERS(실제 양식을 받으면 거기만 고친다)
 *
 * 값은 seed.ts 와 같은 가짜 주문에서 만든다. 그래서 파일을 올리면 장부의 주문 기준 잠정 금액과 맞아떨어진다.
 * 다른 파일은 seed.ts 와 (다른 파일을 가져오지 않는) lib/namhae-format.ts 만 가져온다(샘플 파일 스크립트에서 Node로 바로 실행하기 위해).
 */
import { NAMHAE_SAMPLE_HEADERS } from "../lib/namhae-format.ts";
import { addDays, adReportRows, adSpend, DEMO_OPTIONS, NAMHAE_DEMO_EXCEL_VALUES, NAMHAE_DEMO_ITEMS, rng, wingLines, type AdRow, type Channel, type DemoOption, type DemoWorld,
  type WingLine } from "./seed.ts";

export type Cell = string | number | null;
/** 병합 칸이 있는 머리글용(write-excel-file 의 rowSpan·columnSpan) */
export type MergedCell = Cell | { value: string | number; rowSpan?: number; columnSpan?: number };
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

// ---------- 로켓그로스 정산 리포트 ----------

/** 정산 리포트 한 줄: 로켓그로스 주문 한 줄(옵션·수량)과 매출인식일 */
export type RgLine = { orderId: string; orderDay: string; recognizedOn: string; cycleEnd: string; option: DemoOption; quantity: number };

/** 가짜 판매수수료율(부가세 별도). Wing 수수료와 비슷하게 10.8% */
export const RG_FEE_PCT = 10.8;
/** 가짜 개당 입출고비·배송비(부가세 별도). 판매비용 화면 seed 의 거치대 2,650원·텀블러 3,100원과 합이 같다. */
export const RG_UNIT_COSTS: Record<string, { warehousing: number; shipping: number; size: string }> = {
  "차량용 핸드폰 거치대": { warehousing: 1350, shipping: 1300, size: "소형" },
  "스테인리스 텀블러 500ml": { warehousing: 1600, shipping: 1500, size: "중형" },
};
const rgUnit = (option: DemoOption) => RG_UNIT_COSTS[option.product] ?? { warehousing: 1400, shipping: 1400, size: "소형" };
const rgProductId = (option: DemoOption) =>
  option.productId ?? DEMO_OPTIONS.find((o) => o.product === option.product && o.productId)?.productId ?? "";
const rgFee = (line: RgLine) => Math.round(line.option.price * line.quantity * RG_FEE_PCT / 100);
const rgShipment = (line: RgLine) => `5${line.orderId.slice(-9)}`;
const category = (option: DemoOption, level: 0 | 1) => option.category.split(">")[level] ?? "";

/** 판매 수수료 리포트(CATEGORY_TR) 열. 이 순서. */
export const RG_FEE_COLUMNS: readonly Column<RgLine>[] = [
  ["주문ID", (l) => l.orderId],
  ["등록상품 ID", (l) => rgProductId(l.option)],
  ["옵션ID", (l) => l.option.vendorItemId],
  ["SKU ID", (l) => `10${l.option.vendorItemId.slice(-6)}`],
  ["등록상품명", (l) => l.option.product],
  ["옵션명", (l) => l.option.option],
  ["카테고리ID", (l) => 77000 + DEMO_OPTIONS.indexOf(l.option)],
  ["카테고리명", (l) => category(l.option, 1) || category(l.option, 0)],
  ["거래유형", () => "주문 정산"],
  ["정산유형", () => "주정산"],
  ["판매가(A)", (l) => l.option.price],
  ["판매수량(B)", (l) => l.quantity],
  ["판매액(A*B)", (l) => l.option.price * l.quantity],
  ["쿠팡지원할인(C)", () => 0],
  ["매출금액(A*B-C)", (l) => l.option.price * l.quantity],
  ["즉시할인쿠폰(D)", () => 0],
  ["다운로드쿠폰(E)", () => 0],
  ["판매자할인쿠폰(D+E)", () => 0],
  ["정산대상액", (l) => l.option.price * l.quantity - rgFee(l) - Math.round(rgFee(l) * 0.1)],
  ["판매수수료", (l) => rgFee(l)],
  ["판매수수료 VAT", (l) => Math.round(rgFee(l) * 0.1)],
  ["매출인식일", (l) => l.recognizedOn],
  ["정산주기(종료일)", (l) => l.cycleEnd],
];

type LogisticsLine = RgLine & { kind: "warehousing" | "shipping" };
/** 입출고비/배송비 리포트 열: [위 머리글 묶음(없으면 null), 머리글, 값]. 묶음이 있으면 두 줄 머리글의 아래 줄에 이름이 간다. */
export const RG_LOGISTICS_COLUMNS: readonly (readonly [group: string | null, header: string, value: (row: LogisticsLine) => Cell])[] = [
  [null, "주문ID", (l) => l.orderId],
  [null, "배송ID", (l) => rgShipment(l)],
  [null, "등록상품 ID", (l) => rgProductId(l.option)],
  [null, "옵션ID", (l) => l.option.vendorItemId],
  [null, "SKU ID", (l) => `10${l.option.vendorItemId.slice(-6)}`],
  [null, "등록상품명", (l) => l.option.product],
  [null, "옵션명", (l) => l.option.option],
  ["카테고리", "1차", (l) => category(l.option, 0)],
  ["카테고리", "2차", (l) => category(l.option, 1)],
  [null, "개별포장 상품 사이즈", (l) => rgUnit(l.option).size],
  [null, "물류센터", () => "덕평"],
  [null, "거래유형", (l) => (l.kind === "warehousing" ? "입출고비 정산" : "배송비 정산")],
  [null, "정산유형", () => "주정산"],
  [null, "판매수량", (l) => l.quantity],
  // 할인가는 개당 100원(할인 받은 금액)으로 둔다: 발생비용 − 할인가 = 개당 비용 × 수량
  ["비용", "발생비용(A)", (l) => (rgUnit(l.option)[l.kind] + 100) * l.quantity],
  ["비용", "할인가(B)", (l) => 100 * l.quantity],
  ["비용", "추가비용", () => 0],
  [null, "주문일", (l) => l.orderDay],
  [null, "매출인식일", (l) => l.recognizedOn],
  [null, "정산주기(종료일)", (l) => l.cycleEnd],
];

/** 두 줄 머리글: 묶음 없는 칸은 위아래 병합, 묶음은 가로 병합 */
export function rgLogisticsHeader(): MergedCell[][] {
  const top: MergedCell[] = [];
  const bottom: MergedCell[] = [];
  RG_LOGISTICS_COLUMNS.forEach(([group, header], i) => {
    if (!group) {
      top.push({ value: header, rowSpan: 2 });
      bottom.push(null);
      return;
    }
    const first = RG_LOGISTICS_COLUMNS.findIndex(([g]) => g === group);
    top.push(first === i ? { value: group, columnSpan: RG_LOGISTICS_COLUMNS.filter(([g]) => g === group).length } : null);
    bottom.push(header);
  });
  return [top, bottom];
}

/** 정산주기 종료일: 매출인식일이 든 주의 일요일 */
const weekEnd = (day: string) => addDays(day, (7 - new Date(day + "T00:00:00Z").getUTCDay()) % 7);

/** 최근 days 일(어제까지 매출인식) 로켓그로스 주문 줄. 매출인식일은 주문 다음 날(배송 완료)로 둔다. */
export function rgLines(world: DemoWorld, days = 28): RgLine[] {
  const last = addDays(world.today, -1);
  const first = addDays(world.today, -days);
  return world.growth.flatMap((order) => order.lines.map((line) => {
    const recognizedOn = addDays(order.day, 1);
    return { orderId: order.orderId, orderDay: order.day, recognizedOn, cycleEnd: weekEnd(recognizedOn), option: line.option, quantity: line.quantity };
  })).filter((l) => l.recognizedOn >= first && l.recognizedOn <= last);
}

export type SampleKind = "wing_products" | "wing_seller" | "wing_growth" | "ads_daily" | "ads_report" | "rg_fee" | "rg_logistics"
  | "namhae_excel";
export type SampleSheet = {
  kind: SampleKind; fileName: string; format: "xlsx" | "csv"; rows: Cell[][];
  /** 시트가 여럿이거나 병합 머리글이 있는 엑셀(로켓그로스 정산 리포트). 있으면 rows 대신 이것으로 만든다. */
  sheets?: { sheet: string; rows: MergedCell[][] }[];
};

const compactDays = (lines: RgLine[]) => {
  const days = lines.map((l) => l.recognizedOn).sort();
  return `${(days[0] ?? "").replaceAll("-", "")}-${(days.at(-1) ?? "").replaceAll("-", "")}`;
};

/** 로켓그로스 판매 수수료 리포트(CATEGORY_TR) */
export function rgFeeSample(world: DemoWorld, days = 28): SampleSheet {
  const lines = rgLines(world, days);
  const rows = table(RG_FEE_COLUMNS, lines);
  const sheetRows: MergedCell[][] = [["로켓그로스 판매 수수료 리포트"], [`정산기간: 최근 ${days}일 (개발자 검토용 가짜 자료)`], ...rows];
  return { kind: "rg_fee", format: "xlsx", rows, sheets: [{ sheet: "판매 수수료 리포트", rows: sheetRows }],
    fileName: `로켓그로스_판매수수료리포트_CATEGORY_TR_${compactDays(lines)}.xlsx` };
}

/** 로켓그로스 입출고비/배송비 리포트(WAREHOUSING_SHIPPING): 시트 두 개 */
export function rgLogisticsSample(world: DemoWorld, days = 28): SampleSheet {
  const lines = rgLines(world, days);
  const sheet = (kind: LogisticsLine["kind"], title: string) => {
    const data = lines.map((l) => RG_LOGISTICS_COLUMNS.map(([, , value]) => value({ ...l, kind })));
    const total = lines.reduce((s, l) => s + rgUnit(l.option)[kind] * l.quantity, 0);
    const intro: MergedCell[][] = [[title], ["판매자: 개발자 검토용 가짜 업체"], [], ["합계", total], [], ["안내: 금액은 부가세 별도"]];
    return { sheet: title, rows: [...intro, ...rgLogisticsHeader(), ...data] };
  };
  const sheets = [sheet("warehousing", "입출고비"), sheet("shipping", "배송비")];
  return { kind: "rg_logistics", format: "xlsx", rows: [], sheets,
    fileName: `로켓그로스_입출고비배송비리포트_WAREHOUSING_SHIPPING_${compactDays(lines)}.xlsx` };
}

/** write-excel-file 에 넘길 시트들(여러 시트·병합 머리글). 값 칸은 { value } 로 감싼다. */
export function xlsxSheets(sample: SampleSheet) {
  const wrap = (cell: MergedCell) => (cell === null ? null : typeof cell === "object" ? cell : { value: cell });
  return (sample.sheets ?? [{ sheet: "Sheet1", rows: sample.rows }]).map(({ sheet, rows }) => ({ sheet, data: rows.map((row) => row.map(wrap)) }));
}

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

/** 남해운송 주문 엑셀(추정 형식): 수량·단가가 API 에 없는 주문 NH26120021. 개인정보 칸은 가짜 값(장부가 읽지 않는지 확인용). */
export const NAMHAE_FAKE_PRIVATE = ["가짜수취인", "010-0000-0000", "가짜시 가짜구 가짜로 1", "P000000000000"] as const;
export function namhaeExcelSample(today: string): SampleSheet {
  const items = NAMHAE_DEMO_ITEMS.filter((item) => NAMHAE_DEMO_EXCEL_VALUES[`${item.order_no}/${item.pro_no}`]);
  const value = (header: (typeof NAMHAE_SAMPLE_HEADERS)[number], item: (typeof items)[number]): Cell => {
    const known = NAMHAE_DEMO_EXCEL_VALUES[`${item.order_no}/${item.pro_no}`];
    switch (header) {
      case "주문번호": return item.order_no;
      case "쇼핑몰주문번호": return `CP-${item.order_no.slice(2)}-${item.pro_no}`;
      case "상품코드": return item.product_code || null;
      case "상품명": return item.product_name;
      case "옵션": return item.option_text;
      case "상품URL": return item.product_code ? `https://detail.1688.com/offer/demo-${item.product_code.toLowerCase()}.html` : null;
      case "수량": return known.quantity;
      case "단가(위안)": return Number(known.unitCny);
      case "상품금액(위안)": return Math.round(known.quantity * Number(known.unitCny) * 100) / 100;
      case "수취인명": return NAMHAE_FAKE_PRIVATE[0];
      case "수취인 연락처": return NAMHAE_FAKE_PRIVATE[1];
      case "수취인 주소": return NAMHAE_FAKE_PRIVATE[2];
      case "개인통관고유부호": return NAMHAE_FAKE_PRIVATE[3];
      case "진행상태": return item.product_status;
    }
  };
  const rows: Cell[][] = [[...NAMHAE_SAMPLE_HEADERS], ...items.map((item) => NAMHAE_SAMPLE_HEADERS.map((h) => value(h, item)))];
  return { kind: "namhae_excel", format: "xlsx", rows, fileName: `남해운송_주문엑셀_추정형식_${today.replaceAll("-", "")}.xlsx` };
}

/** CSV 글자(UTF-8 BOM 포함). 쉼표·따옴표가 있는 칸은 따옴표로 감싼다. */
export function toCsv(rows: Cell[][]): string {
  const cell = (value: Cell) => {
    const text = value === null ? "" : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return "﻿" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
