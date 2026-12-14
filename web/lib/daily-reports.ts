export type OrderChannel = "seller" | "growth";
export type ProductReportSource = "wing_products" | "wing_seller" | "wing_growth";
export type DailyReportSource = ProductReportSource | "wing_summary" | "ads_growth" | "ads_archive" | "ads_archive_month";
export type ReportSaleItem = {
  vendorItemId: string; name: string; productName?: string; channel?: OrderChannel; amount: number; quantity: number;
  /** Wing 판매분석의 총 매출(원)·총 취소 금액·총 취소된 상품수. 매출(원)과의 관계는 실제 파일로 확인 전이라 계산에 쓰지 않는다. */
  grossAmount?: number; cancelAmount?: number; cancelQuantity?: number;
};
/** 광고센터 상세 보고서의 하루·광고집행 옵션별 합계. amount = 광고비 합계(원). */
export type AdProductItem = {
  vendorItemId: string; name: string; amount: number; quantity: null;
  conversionRevenue1d: number | null; conversionRevenue14d: number | null; clicks: number | null; impressions: number | null;
};
/** 광고센터 상세 보고서 종류별 저장 이름: 매출성장 광고(PA), 신규 구매 고객 확보 광고(NCA). 서로 덮어쓰지 않게 따로 둔다. */
export type AdReportKind = "pa" | "nca";
export type AdTotalSource = "ads_pa" | "ads_nca";
export type AdProductsSource = "ads_products_pa" | "ads_products_nca";
export type DailyOrderPreviews = Record<string, Partial<Record<OrderChannel, ReportSaleItem[]>>>;
export type RawDailyReport = {
  report_date: string;
  source: DailyReportSource | AdTotalSource;
  amount: number;
  quantity: number | null;
  sales_items?: ReportSaleItem[] | null;
  saved_at?: string;
};
export type AdProductsReport = {
  report_date: string;
  source: AdProductsSource;
  amount: number;
  quantity: null;
  sales_items: AdProductItem[];
  saved_at?: string;
};
export type ParsedDailyReport = RawDailyReport | AdProductsReport;

type Cell = string | number | boolean | Date | null | undefined;

function isProductReport(source: string): source is ProductReportSource {
  return source === "wing_products" || source === "wing_seller" || source === "wing_growth";
}

const scopedChannel = { wing_products: undefined, wing_seller: "seller", wing_growth: "growth" } as const;

export function reportDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + "T00:00:00Z");
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

const optionalWhole = (value: unknown) => value === undefined || Number.isSafeInteger(value);
const nullableCount = (value: unknown) => value === null || (Number.isSafeInteger(value) && (value as number) >= 0);

function validAdProducts(row: AdProductsReport) {
  if (!Number.isSafeInteger(row.amount) || row.amount < 0 || row.quantity !== null
    || !Array.isArray(row.sales_items) || row.sales_items.length > 1000) return false;
  const items = row.sales_items;
  return items.every((item) => item && typeof item.vendorItemId === "string" && /^\d{1,30}$/.test(item.vendorItemId)
    && typeof item.name === "string" && item.name.length <= 500
    && Number.isSafeInteger(item.amount) && item.amount >= 0 && item.quantity === null
    && (item.conversionRevenue1d === null || Number.isSafeInteger(item.conversionRevenue1d))
    && (item.conversionRevenue14d === null || Number.isSafeInteger(item.conversionRevenue14d))
    && nullableCount(item.clicks) && nullableCount(item.impressions))
    && new Set(items.map((item) => item.vendorItemId)).size === items.length
    && items.reduce((sum, item) => sum + item.amount, 0) === row.amount;
}

export function validReport(row: ParsedDailyReport, today: string) {
  if (!row || !reportDate(row.report_date) || row.report_date > today) return false;
  if (isAdProductsReport(row)) return validAdProducts(row);
  if (row.source === "ads_archive_month") {
    return row.report_date.endsWith("-01") && row.amount >= 0 && validMonthlyAmount(row.amount)
      && row.quantity === null && row.sales_items == null;
  }
  if (!Number.isSafeInteger(row.amount)) return false;
  if (row.source === "ads_growth" || row.source === "ads_archive" || row.source === "ads_pa" || row.source === "ads_nca") {
    return row.amount >= 0 && row.quantity === null && row.sales_items == null;
  }
  if (row.source === "wing_summary") return validQuantity(row.quantity) && row.sales_items == null;
  if (!isProductReport(row.source) || !validQuantity(row.quantity) || !Array.isArray(row.sales_items)
    || row.sales_items.length > 1000) return false;
  const items = row.sales_items;
  const scope = scopedChannel[row.source];
  return items.every((item) => item && typeof item.vendorItemId === "string" && /^\d{1,30}$/.test(item.vendorItemId)
    && typeof item.name === "string" && item.name.length <= 500
    && (item.productName === undefined || (typeof item.productName === "string" && item.productName.length <= 500))
    && (scope ? item.channel === scope : item.channel === undefined || item.channel === "seller" || item.channel === "growth")
    && Number.isSafeInteger(item.amount) && validQuantity(item.quantity)
    && optionalWhole(item.grossAmount) && optionalWhole(item.cancelAmount)
    && (item.cancelQuantity === undefined || validQuantity(item.cancelQuantity)))
    && new Set(items.map((item) => `${item.channel ?? ""}|${item.vendorItemId}`)).size === items.length
    && items.reduce((sum, item) => sum + item.amount, 0) === row.amount
    && items.reduce((sum, item) => sum + item.quantity, 0) === row.quantity;
}

const clean = (value: Cell) => String(value ?? "").trim().replace(/^\uFEFF/, "");
const header = (value: Cell) => clean(value).toLowerCase().replace(/[\s()]/g, "");
const validQuantity = (value: unknown) => typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= 2_147_483_647;
const validMonthlyAmount = (value: number) => typeof value === "number" && Number.isFinite(value)
  && Number.isSafeInteger(Math.round(value * 10)) && Number(value.toFixed(1)) === value;

function wholeNumber(value: Cell) {
  const text = clean(value).replace(/[,₩￦\s원]/g, "");
  if (!/^-?\d+(?:\.0+)?$/.test(text) || !Number.isSafeInteger(Number(text))) return null;
  return Number(text);
}

function fullDate(value: Cell) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = clean(value);
  const match = text.match(/^(\d{4})(\d{2})(\d{2})(?:\.0+)?$/)
    ?? text.match(/^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})\.?$/);
  if (!match) return "";
  const [, y, m, d] = match;
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/** 옵션 ID 셀. 엑셀이 실수로 읽어 "93000000001.0"처럼 와도 정수 문자열로 맞춘다. */
export function optionId(value: Cell) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? String(value) : "";
  const text = clean(value).replace(/\.0+$/, "");
  return /^\d{1,30}$/.test(text) ? text : "";
}

/** 쉼표·원·% 를 지운 숫자. 빈칸과 "-"는 0, 숫자가 아니면 null. */
function looseNumber(value: Cell) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = clean(value).replace(/[,₩￦\s원%]/g, "");
  if (!text || text === "-") return 0;
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
}

/**
 * 파일 이름 속 날짜(YYYYMMDD 또는 YYYY-MM-DD). 보수적으로 찾는다.
 * - 앞뒤가 다른 숫자에 붙어 있으면(20261213153000 같은 다운로드 시각) 날짜로 보지 않는다.
 * - 날짜 뒤의 시각("2026-12-01T10-20-30", "_153000")이나 중복 다운로드 표시("(1)")는 무시하고 날짜 부분만 쓴다.
 * - 같은 날짜가 두 번 나오면 하나로 센다. 서로 다른 날짜가 여럿이면 쓰지 않는다(businessDay가 거부).
 * 다운로드한 날짜가 붙은 파일 이름이면 틀린 날짜일 수 있으므로, 저장 메시지에 쓴 날짜를 보여 준다(usedFileNameDay).
 */
export function fileNameDays(name: string) {
  const days = new Set<string>();
  for (const match of name.matchAll(/(?<!\d)(\d{4})-?(\d{2})-?(\d{2})(?!\d)/g)) {
    const [whole, y, m, d] = match;
    if (whole.length !== 8 && whole.length !== 10) continue;
    const day = `${y}-${m}-${d}`;
    if (reportDate(day)) days.add(day);
  }
  return [...days].sort();
}

function parseWingProducts(rows: Cell[][], headings: string[], businessDate: string, source: ProductReportSource): RawDailyReport[] {
  // 머리글은 정규화한 이름이 완전히 같을 때만 찾는다(총 매출(원)이 매출(원)으로 잡히지 않게).
  const col = (...names: string[]) => headings.findIndex((c) => names.includes(c));
  const idCol = col("옵션id");
  const amountCol = col("매출원");
  const quantityCol = col("판매량");
  const dateCol = col("날짜", "일자", "date");
  const nameCol = col("상품명");
  const optionCol = col("옵션명");
  const channelCol = col("판매방식");
  const grossCol = col("총매출원");
  const cancelAmountCol = col("총취소금액", "총취소금액원");
  const cancelQuantityCol = col("총취소된상품수");
  const scope = scopedChannel[source];
  if (idCol < 0 || amountCol < 0 || quantityCol < 0) {
    throw new Error("Wing 판매분석에서 내려받은 상품별 판매 파일인지 확인해 주세요. 옵션 ID, 매출(원), 판매량 열이 필요합니다.");
  }
  if (dateCol < 0 && !reportDate(businessDate)) {
    throw new Error("상품별 판매 파일에 날짜 열이 없습니다. Wing 조회 기간을 하루로 지정한 뒤 그 날짜를 입력하세요.");
  }
  const days = new Map<string, Map<string, ReportSaleItem>>();
  if (dateCol < 0) days.set(businessDate, new Map());
  // 보관만 하는 칸(총 매출·취소)은 숫자가 아니면("-", 빈칸 등) 없는 것으로 보고 파일을 거부하지 않는다.
  const optional = (row: Cell[], column: number) => (column < 0 ? undefined : wholeNumber(row[column]) ?? undefined);
  for (const [index, row] of rows.slice(1).entries()) {
    const rawId = clean(row[idCol]);
    if (!rawId || /^(합계|총계|전체합계|total)$/i.test(rawId.replace(/\s/g, ""))) continue;
    const id = optionId(row[idCol]);
    const date = dateCol < 0 ? businessDate : fullDate(row[dateCol]);
    const amount = wholeNumber(row[amountCol]);
    const quantity = wholeNumber(row[quantityCol]);
    if (!id || !reportDate(date) || amount === null || quantity === null) {
      throw new Error(`${index + 2}번째 줄의 날짜, 옵션 ID, 매출(원), 판매량을 확인해 주세요.`);
    }
    const grossAmount = optional(row, grossCol);
    const cancelAmount = optional(row, cancelAmountCol);
    const cancelQuantity = optional(row, cancelQuantityCol);
    const items = days.get(date) ?? new Map();
    const rawChannel = clean(row[channelCol]).replace(/\s/g, "");
    const channel: OrderChannel | undefined = rawChannel.includes("로켓그로스") ? "growth"
      : rawChannel.includes("판매자배송") ? "seller" : undefined;
    if (scope && channelCol >= 0 && channel !== scope) {
      throw new Error(`${index + 2}번째 줄의 판매방식이 올리려는 자료 종류와 달라요.`);
    }
    const itemChannel = scope ?? channel;
    const key = `${itemChannel ?? ""}|${id}`;
    if (items.has(key)) throw new Error(`${date} 옵션 ${id}가 여러 번 나와요. 중복된 파일 행을 확인해 주세요.`);
    const productName = clean(row[nameCol]).slice(0, 500);
    const optionName = clean(row[optionCol]).slice(0, 500);
    items.set(key, { vendorItemId: id, name: optionName || productName,
      ...(optionName && productName && optionName !== productName && { productName }),
      ...(itemChannel && { channel: itemChannel }), amount, quantity,
      ...(grossAmount !== undefined && { grossAmount }),
      ...(cancelAmount !== undefined && { cancelAmount }),
      ...(cancelQuantity !== undefined && { cancelQuantity }) });
    days.set(date, items);
  }
  if (!days.size || days.size > 3660) throw new Error("상품별 판매 자료의 날짜를 확인해 주세요.");
  return [...days.entries()].map(([report_date, items]) => {
    const sales_items = [...items.values()];
    return { report_date, source, amount: sales_items.reduce((sum, item) => sum + item.amount, 0),
      quantity: sales_items.reduce((sum, item) => sum + item.quantity, 0), sales_items };
  });
}

function parseWorkbookMonthlyAdvertising(rows: Cell[][]): RawDailyReport[] {
  const headings = rows.findIndex((row) => row.map(header).includes("월") && row.map(header).includes("광고비"));
  const year = rows.slice(0, headings).flat().map(clean).find((cell) => /^\d{4}년$/.test(cell));
  if (headings < 0 || !year) throw new Error("엑셀 월 합계에서 연도, 월, 광고비 열을 확인해 주세요.");
  const columns = rows[headings].map(header);
  const monthCol = columns.indexOf("월");
  const amountCol = columns.indexOf("광고비");
  const reports = new Map<string, RawDailyReport>();
  for (const row of rows.slice(headings + 1)) {
    const month = clean(row[monthCol]).match(/^(0?[1-9]|1[0-2])월$/)?.[1];
    const text = clean(row[amountCol]).replace(/[,₩￦\s원]/g, "");
    if (!month || !text) continue;
    const amount = Number(text);
    if (!/^\d+(?:\.\d+)?$/.test(text) || !validMonthlyAmount(amount)) throw new Error(`${month}월 광고비를 확인해 주세요.`);
    const report_date = `${year.slice(0, 4)}-${month.padStart(2, "0")}-01`;
    if (reports.has(report_date)) throw new Error(`${month}월 광고비가 여러 줄입니다.`);
    reports.set(report_date, { report_date, source: "ads_archive_month", amount, quantity: null });
  }
  if (!reports.size) throw new Error("엑셀에 입력된 월 광고비 합계가 없습니다.");
  return [...reports.values()];
}

/** 광고센터 상세 보고서(매출성장 광고 / 신규 구매 고객 확보)인지: 캠페인 ID 또는 광고집행 옵션 ID 열이 있으면 상세. */
const detailedAdHeader = (row: Cell[]) => {
  const names = row.map(header);
  return names.includes("캠페인id") || names.includes("광고집행옵션id");
};

/**
 * 원 단위로 반올림하면서 합이 반올림한 합계와 같게 나눈다(큰 나머지 순으로 1원씩).
 * 옵션마다 따로 반올림하면 100.5 + 100.5 → 202원처럼 그날 합계(201원)보다 커질 수 있어서.
 */
export function roundParts(values: number[]) {
  const target = Math.round(values.reduce((sum, value) => sum + value, 0));
  const floors = values.map(Math.floor);
  let left = target - floors.reduce((sum, value) => sum + value, 0);
  const order = values.map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index]++;
    left--;
  }
  return floors;
}

/**
 * 광고센터 상세 보고서 → (a) 날짜별 광고비 합계, (b) 날짜·광고집행 옵션별 광고비.
 * 광고비는 전환이 난 옵션이 아니라 광고를 집행한 옵션(광고집행 옵션ID)에 붙인다.
 * 매출성장 광고(PA)는 '광고비' 열 → ads_pa / ads_products_pa,
 * 신규 구매 고객 확보 광고(NCA)는 '집행 광고비' 열 → ads_nca / ads_products_nca.
 * 두 보고서는 저장 이름이 달라 같은 날을 올려도 서로 덮어쓰지 않고, 그날 광고비는 둘을 더한다.
 * 광고집행 옵션 ID 열이 없는 보고서(캠페인 단위)는 그날 옵션별 줄을 빈 목록으로 저장한다(예전에 올린 옵션별 광고비를 지움).
 */
function parseDetailedAdvertising(rows: Cell[][], headerRow: number): ParsedDailyReport[] {
  const headings = rows[headerRow].map(header);
  const col = (...names: string[]) => headings.findIndex((c) => names.includes(c));
  const dateCol = col("날짜", "일자");
  const paCol = col("광고비");
  const kind: AdReportKind = paCol >= 0 ? "pa" : "nca";
  const amountCol = paCol >= 0 ? paCol : col("집행광고비", "집행광고비원");
  const optionCol = col("광고집행옵션id");
  const nameCol = col("광고집행상품명");
  const revenue1dCol = col("총전환매출액1일");
  const revenue14dCol = col("총전환매출액14일");
  const clicksCol = col("클릭수");
  const impressionsCol = col("노출수");
  if (amountCol < 0) throw new Error("광고센터 보고서에서 광고비(또는 집행 광고비) 열을 찾지 못했어요.");
  if (dateCol < 0) {
    throw new Error("기간 전체를 합친 보고서라 날짜별 광고비를 알 수 없어요. 광고센터 보고서에서 기간 구분을 ‘일별’로 골라 다시 내려받아 주세요.");
  }
  const totals = new Map<string, number>();
  const products = new Map<string, Map<string, AdProductItem>>();
  const noOptions = optionCol < 0;
  const optional = (row: Cell[], column: number) => {
    if (column < 0) return null;
    const value = looseNumber(row[column]);
    return value === null ? NaN : Math.round(value);
  };
  for (const [index, row] of rows.slice(headerRow + 1).entries()) {
    const line = headerRow + index + 2;
    const text = clean(row[dateCol]);
    if (!text || /^(합계|총계|total)$/i.test(text.replace(/\s/g, ""))) continue;
    const date = fullDate(row[dateCol]);
    const cost = looseNumber(row[amountCol]);
    if (!reportDate(date) || cost === null || cost < 0) {
      throw new Error(`${line}번째 줄의 날짜나 광고비를 확인해 주세요.`);
    }
    totals.set(date, (totals.get(date) ?? 0) + cost);
    const items = products.get(date) ?? new Map<string, AdProductItem>();
    products.set(date, items);
    if (noOptions) continue;
    const rawId = clean(row[optionCol]);
    if (!rawId || rawId === "-") continue;
    const id = optionId(row[optionCol]);
    const numbers = [revenue1dCol, revenue14dCol, clicksCol, impressionsCol].map((column) => optional(row, column));
    if (!id || numbers.some((value) => Number.isNaN(value))) {
      throw new Error(`${line}번째 줄의 광고집행 옵션 ID나 숫자 칸을 확인해 주세요.`);
    }
    const [revenue1d, revenue14d, clicks, impressions] = numbers;
    const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
    const before = items.get(id);
    items.set(id, {
      vendorItemId: id,
      name: before?.name || clean(row[nameCol]).slice(0, 500),
      // 줄마다 반올림하지 않고 원 단위 합계를 아래에서 한 번 반올림한다.
      amount: (before?.amount ?? 0) + cost,
      quantity: null,
      conversionRevenue1d: add(before?.conversionRevenue1d ?? null, revenue1d),
      conversionRevenue14d: add(before?.conversionRevenue14d ?? null, revenue14d),
      clicks: add(before?.clicks ?? null, clicks),
      impressions: add(before?.impressions ?? null, impressions),
    });
  }
  if (totals.size < 1 || totals.size > 3660) throw new Error("일별 광고비 자료가 없거나 10년 범위를 넘습니다.");
  const reports: ParsedDailyReport[] = [...totals].map(([report_date, amount]) => (
    { report_date, source: `ads_${kind}`, amount: Math.round(amount), quantity: null }));
  for (const [report_date, items] of products) {
    const list = [...items.values()];
    const amounts = roundParts(list.map((item) => item.amount));
    const sales_items = list.map((item, index) => ({ ...item, amount: amounts[index] }));
    reports.push({ report_date, source: `ads_products_${kind}`, quantity: null, sales_items,
      amount: sales_items.reduce((sum, item) => sum + item.amount, 0) });
  }
  return reports;
}

/**
 * 서버로 나눠 보낼 묶음. 한 묶음의 JSON 크기가 maxBytes(기본 1.5MB)를 넘지 않게 줄 단위로 나눈다.
 * (next.config.ts의 서버 액션 본문 한도 8MB보다 넉넉히 작게)
 */
export function reportChunks<T>(rows: T[], maxBytes = 1_500_000): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const row of rows) {
    const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
    if (current.length && size + bytes > maxBytes) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += bytes;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function isAdProductsReport(row: ParsedDailyReport): row is AdProductsReport {
  return row.source === "ads_products_pa" || row.source === "ads_products_nca";
}

/** 저장을 마친 뒤 보여 줄 문장. dayLabel은 화면의 날짜 표기 함수(이 파일은 다른 파일을 가져오지 않음). */
export function savedReportMessage(rows: ParsedDailyReport[], dayLabel: (day: string) => string, fileNameDay?: string | null) {
  const months = rows.every((row) => row.source === "ads_archive_month");
  const days = [...new Set(rows.map((row) => row.report_date))].sort();
  const products = rows.some((row) => isAdProductsReport(row) && row.sales_items.length > 0) ? " 광고한 상품별 광고비도 함께 저장했어요." : "";
  const fromName = fileNameDay ? `파일 이름의 날짜 ${fileNameDay}로 저장했어요. 날짜가 틀리면 조회일을 넣고 다시 올려 주세요. ` : "";
  if (days.length === 1 && !months) return `${fromName}${dayLabel(days[0])} 자료를 저장했어요.${products}`;
  // 여러 날(달)이면 몇 일치인지와 실제 날짜 범위를 함께: "14일치(11/29~12/12) 자료를 저장했어요."
  const short = (day: string) => months ? day.slice(0, 7) : `${day.slice(5, 7)}/${day.slice(8, 10)}`;
  const range = days.length > 1 ? `(${short(days[0])}~${short(days[days.length - 1])})` : `(${short(days[0] ?? "")})`;
  return `${fromName}${days.length.toLocaleString("ko-KR")}${months ? "개월" : "일"}치${range} 자료를 저장했어요.${products}`;
}

/** 저장할 때 파일 이름의 날짜를 썼다면 그 날짜(화면 메시지용). 조회일을 넣었거나 파일에 날짜 열이 있으면 null. */
export function usedFileNameDay(rows: Cell[][], source: DailyReportSource, rangeStart: string, fileName: string) {
  if (!isProductReport(source) || reportDate(rangeStart)) return null;
  if ((rows[0] ?? []).map(header).some((c) => ["날짜", "일자", "date"].includes(c))) return null;
  const days = fileNameDays(fileName);
  return days.length === 1 ? days[0] : null;
}

/** 파일에 날짜가 없을 때 쓸 날짜: 입력한 조회일 → 파일 이름의 날짜 순. */
function businessDay(rangeStart: string, fileName: string) {
  if (reportDate(rangeStart)) return rangeStart;
  const days = fileNameDays(fileName);
  if (days.length > 1) {
    throw new Error(`파일 이름에 여러 날짜(${days[0]} ~ ${days.at(-1)})가 있어요. Wing에서 하루만 조회해 내려받거나 조회일을 입력하세요.`);
  }
  return days[0] ?? "";
}

export function parseDailyReport(rows: Cell[][], source: Exclude<DailyReportSource, "ads_growth">, rangeStart: string, fileName?: string): RawDailyReport[];
export function parseDailyReport(rows: Cell[][], source: DailyReportSource, rangeStart: string, fileName?: string): ParsedDailyReport[];
export function parseDailyReport(rows: Cell[][], source: DailyReportSource, rangeStart: string, fileName = ""): ParsedDailyReport[] {
  if (source === "ads_archive_month") return parseWorkbookMonthlyAdvertising(rows);
  const headings = (rows[0] ?? []).map(header);
  if (isProductReport(source)) {
    const hasDate = headings.some((c) => ["날짜", "일자", "date"].includes(c));
    return parseWingProducts(rows, headings, hasDate ? rangeStart : businessDay(rangeStart, fileName), source);
  }
  const detailed = rows.slice(0, 12).findIndex(detailedAdHeader);
  if (detailed >= 0) return parseDetailedAdvertising(rows, detailed);
  const dateCol = headings.findIndex((c) => ["날짜", "일자", "date", "category", "카테고리"].includes(c));
  const amountCol = headings.findIndex((c) => ["집행광고비원", "집행광고비"].includes(c));
  if (dateCol < 0 || amountCol < 0) {
    throw new Error("광고센터에서 받은 광고비 자료인지 확인해 주세요. 날짜와 광고비(또는 집행 광고비) 열이 필요합니다.");
  }
  const days = new Map<string, RawDailyReport>();
  let year = reportDate(rangeStart) ? Number(rangeStart.slice(0, 4)) : null;
  let previousMonth = reportDate(rangeStart) ? Number(rangeStart.slice(5, 7)) : null;

  for (const [index, row] of rows.slice(1).entries()) {
    const rawDate = row[dateCol];
    const text = clean(rawDate);
    if (!text || /^(합계|총계|total)$/i.test(text)) continue;
    let date = fullDate(rawDate);
    const short = text.match(/^(\d{1,2})[.\/-]\s*(\d{1,2})(?:\s*\([^)]*\))?$/);
    if (!date && short && year !== null) {
      const [, m, d] = short;
      if (previousMonth === 12 && Number(m) === 1) year++;
      previousMonth = Number(m);
      date = `${year}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
    const amount = wholeNumber(row[amountCol]);
    if (!reportDate(date) || amount === null || amount < 0) {
      throw new Error(`${index + 2}번째 줄의 날짜나 금액을 확인해 주세요. 날짜에 연도가 없으면 조회 시작일을 입력하세요.`);
    }
    if (days.has(date)) throw new Error(`${date} 집행 광고비가 여러 줄입니다. 광고센터의 일별 자료를 올려 주세요.`);
    days.set(date, { report_date: date, source: "ads_growth", amount, quantity: null });
  }
  if (days.size < 1 || days.size > 3660) throw new Error("일별 자료가 없거나 10년 범위를 넘습니다.");
  return [...days.values()];
}

export function delimitedReport(text: string) {
  const delimiter = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') {
      value += ch;
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (quoted || (ch !== delimiter && ch !== "\r" && ch !== "\n")) {
      value += ch;
    } else {
      row.push(value);
      value = "";
      if (ch !== delimiter) {
        rows.push(row);
        row = [];
        if (ch === "\r" && text[i + 1] === "\n") i++;
      }
    }
  }
  if (quoted) throw new Error("CSV의 따옴표 형식을 확인해 주세요.");
  if (value || row.length) rows.push([...row, value]);
  return rows;
}
