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
export type DailyOrderPreviews = Record<string, Partial<Record<OrderChannel, ReportSaleItem[]>>>;
export type RawDailyReport = {
  report_date: string;
  source: DailyReportSource;
  amount: number;
  quantity: number | null;
  sales_items?: ReportSaleItem[] | null;
  saved_at?: string;
};
export type AdProductsReport = {
  report_date: string;
  source: "ads_products";
  amount: number;
  quantity: null;
  sales_items: AdProductItem[];
  saved_at?: string;
};
export type ParsedDailyReport = RawDailyReport | AdProductsReport;

type Cell = string | number | boolean | Date | null | undefined;

function isProductReport(source: DailyReportSource): source is ProductReportSource {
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
  if (row.source === "ads_products") return validAdProducts(row);
  if (row.source === "ads_archive_month") {
    return row.report_date.endsWith("-01") && row.amount >= 0 && validMonthlyAmount(row.amount)
      && row.quantity === null && row.sales_items == null;
  }
  if (!Number.isSafeInteger(row.amount)) return false;
  if (row.source === "ads_growth" || row.source === "ads_archive") {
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
 * 파일 이름 속 날짜(YYYYMMDD 또는 YYYY-MM-DD). 앞뒤가 다른 숫자에 붙어 있으면(다운로드 시각 같은 긴 숫자) 날짜로 보지 않는다.
 * 같은 날짜가 두 번 나오면 하나로 센다.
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
  const optional = (row: Cell[], column: number, line: number, label: string) => {
    if (column < 0 || clean(row[column]) === "") return undefined;
    const value = wholeNumber(row[column]);
    if (value === null) throw new Error(`${line}번째 줄의 ${label}을 확인해 주세요.`);
    return value;
  };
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
    const grossAmount = optional(row, grossCol, index + 2, "총 매출(원)");
    const cancelAmount = optional(row, cancelAmountCol, index + 2, "총 취소 금액");
    const cancelQuantity = optional(row, cancelQuantityCol, index + 2, "총 취소된 상품수");
    const items = days.get(date) ?? new Map();
    const rawChannel = clean(row[channelCol]);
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
 * 광고센터 상세 보고서 → (a) 날짜별 광고비 합계(ads_growth), (b) 날짜·광고집행 옵션별 광고비(ads_products).
 * 광고비는 전환이 난 옵션이 아니라 광고를 집행한 옵션(광고집행 옵션ID)에 붙인다.
 * 매출성장 광고는 '광고비', 신규 구매 고객 확보 광고는 '집행 광고비' 열을 쓴다.
 */
function parseDetailedAdvertising(rows: Cell[][], headerRow: number): ParsedDailyReport[] {
  const headings = rows[headerRow].map(header);
  const col = (...names: string[]) => headings.findIndex((c) => names.includes(c));
  const dateCol = col("날짜", "일자");
  const amountCol = col("광고비", "집행광고비", "집행광고비원");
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
    if (optionCol < 0) continue;
    const items = products.get(date) ?? new Map<string, AdProductItem>();
    products.set(date, items);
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
    { report_date, source: "ads_growth", amount: Math.round(amount), quantity: null }));
  for (const [report_date, items] of products) {
    const sales_items = [...items.values()].map((item) => ({ ...item, amount: Math.round(item.amount) }));
    reports.push({ report_date, source: "ads_products", quantity: null, sales_items,
      amount: sales_items.reduce((sum, item) => sum + item.amount, 0) });
  }
  return reports;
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
