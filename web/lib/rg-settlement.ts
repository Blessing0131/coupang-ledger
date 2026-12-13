/**
 * 로켓그로스 정산 리포트(Wing → 정산 → 로켓그로스 정산현황 → 정산 리포트) 엑셀 읽기와 옵션별 실제 비용 계산.
 *
 * 두 종류를 받는다(docs/reference/coupang-formats.md 3절).
 * - 판매 수수료 리포트(CATEGORY_TR): 머리글 1줄(보통 3행). 판매수수료와 판매수수료 VAT가 따로 있다.
 * - 입출고비/배송비 리포트(WAREHOUSING_SHIPPING): 시트 '입출고비'·'배송비', 머리글 2줄 병합(보통 7~8행).
 *   아래 줄에 값이 있으면 아래 줄 이름을 쓴다.
 * 형식이 조금 바뀌어도 읽도록 머리글 줄은 위에서 12줄 안에서 '옵션ID' 칸을 찾아 정한다.
 *
 * 구매자 정보(이름·주소·전화)는 이 리포트에 없고, 읽지도 저장하지도 않는다. 주문ID·배송ID만 쓴다.
 *
 * 이 파일은 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

export type RgReportType = "fee" | "warehousing" | "shipping";
type Cell = string | number | boolean | Date | null | undefined;

export type RgSettlementLine = {
  report_type: RgReportType;
  order_id: string;
  /** 배송ID(입출고비/배송비 리포트). 판매 수수료 리포트는 빈 문자열 */
  shipment_id: string;
  vendor_item_id: string;
  transaction_type: string;
  recognized_on: string;
  /** 같은 파일에서 위 칸이 모두 같은 줄이 여러 개일 때의 순번(0부터). 같은 파일을 다시 올리면 같은 줄을 덮어쓴다. */
  seq: number;
  settlement_type: string | null;
  product_name: string;
  option_name: string;
  /** 정산취소 줄은 음수 */
  quantity: number;
  /** 판매 수수료 리포트의 판매액(A*B). 입출고비/배송비 리포트는 null */
  sales_amount: number | null;
  /** 판매수수료 + 판매수수료 VAT */
  fee_won: number | null;
  /** 판매수수료 VAT */
  fee_vat_won: number | null;
  /**
   * 입출고비·배송비 = 발생비용(A) − 할인가(B) + 추가비용. (가정: 할인가는 할인 받은 금액, 추가비용은 더 낸 금액,
   * 모두 부가세 별도. 실제 리포트로 확인 필요)
   */
  cost_won: number | null;
  size_tier: string | null;
  cycle_end: string | null;
  /** 어느 업로드로 들어온 줄인지(rg_settlement_uploads). 화면에서 읽을 때만 채운다 */
  upload_id?: string | null;
};

/** 파일 하나를 올린 기록. 예상 줄 수와 저장된 줄 수가 다르면 '일부만 저장됨'. */
export type RgUpload = {
  upload_id: string;
  report_kind: "fee" | "warehousing_shipping";
  /** 파일 안 정산주기(종료일) 중 가장 늦은 날 */
  cycle_end: string | null;
  /** 파일 내용의 SHA-256(16진수 64자). 같은 종류·같은 정산주기·같은 내용이면 같은 파일로 본다 */
  file_hash: string;
  file_name: string;
  expected_lines: number;
  saved_lines: number;
  skipped_lines: number;
  incomplete_options: string[];
  uploaded_at?: string;
};

export type RgParseResult = {
  kind: "fee" | "warehousing_shipping";
  lines: RgSettlementLine[];
  sheets: string[];
  /** 읽지 못해 건너뛴 줄 수(필수 숫자 칸이 비었거나 '-', 옵션ID·날짜 오류 등) */
  skipped: number;
  /** 건너뛴 줄 위치 예시(앞 5개), 예: "'입출고비' 시트 12번째 줄" */
  skippedExamples: string[];
  /** 건너뛴 줄이 있었던 옵션ID. 이 옵션은 자료가 모자라 '판매비용에 쓸 수 있는 값'을 만들지 않는다 */
  incompleteOptions: string[];
};

const clean = (value: Cell) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "")).trim().replace(/^﻿/, "");
const header = (value: Cell) => clean(value).toLowerCase().replace(/[\s()]/g, "");

function digits(value: Cell) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  const text = clean(value).replace(/\.0+$/, "");
  return /^\d{1,30}$/.test(text) ? text : null;
}

/** 꼭 있어야 하는 숫자 칸(판매수수료·판매액·발생비용·판매수량): 빈칸이나 "-"면 null(그 줄은 읽지 못한 줄). */
function requiredAmount(value: Cell) {
  const text = clean(value);
  if (!text || text === "-") return null;
  return amount(value);
}

/** 없으면 0으로 보는 숫자 칸(할인가·추가비용). */
function amount(value: Cell) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : null;
  const text = clean(value).replace(/[,₩￦\s원]/g, "");
  if (!text || text === "-") return 0;
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Math.round(Number(text)) : null;
}

export function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + "T00:00:00Z");
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function day(value: Cell) {
  const text = clean(value);
  const match = text.match(/^(\d{4})(\d{2})(\d{2})(?:\.0+)?$/) ?? text.match(/^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})/);
  if (!match) return null;
  const result = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  return validDay(result) ? result : null;
}

const FEE_COLUMNS = ["주문id", "등록상품id", "옵션id", "skuid", "등록상품명", "옵션명", "카테고리id", "카테고리명", "거래유형", "정산유형",
  "판매가a", "판매수량b", "판매액a*b", "쿠팡지원할인c", "매출금액a*b-c", "즉시할인쿠폰d", "다운로드쿠폰e", "판매자할인쿠폰d+e",
  "정산대상액", "판매수수료", "판매수수료vat", "매출인식일", "정산주기종료일"];
const LOGISTICS_COLUMNS = ["주문id", "배송id", "등록상품id", "옵션id", "skuid", "등록상품명", "옵션명", "1차", "2차", "개별포장상품사이즈",
  "물류센터", "거래유형", "정산유형", "판매수량", "발생비용a", "할인가b", "추가비용", "주문일", "매출인식일", "정산주기종료일"];
const KNOWN = new Set([...FEE_COLUMNS, ...LOGISTICS_COLUMNS]);
const known = (row: Cell[] | undefined) => (row ?? []).filter((cell) => KNOWN.has(header(cell))).length;

/**
 * 머리글 줄 찾기: 위 12줄 안에서 '옵션ID' 칸이 있는 줄. 바로 아래 줄이 자료가 아니고(옵션ID 칸이 빔) 비어 있지 않으면
 * 두 줄 머리글로 보고 합친다(아래 줄 값이 있으면 아래 줄). '옵션ID'가 아래 줄에 있고 위 줄에도 알려진 이름이 있으면 위 줄과 합친다.
 */
export function findHeader(rows: Cell[][]) {
  const at = rows.slice(0, 12).findIndex((row) => row.some((cell) => header(cell) === "옵션id"));
  if (at < 0) return null;
  const idCol = rows[at].findIndex((cell) => header(cell) === "옵션id");
  const next = rows[at + 1];
  let top = at;
  let bottom = at;
  if (next && !digits(next[idCol]) && next.some((cell) => clean(cell) !== "") && known(next) > 0) bottom = at + 1;
  else if (at > 0 && known(rows[at - 1]) > 0) top = at - 1;
  const width = Math.max(rows[top].length, rows[bottom].length);
  const names = Array.from({ length: width }, (_, c) => header(rows[bottom][c]) || header(rows[top][c]));
  return { names, dataStart: bottom + 1 };
}

const sheetType = (sheet: string, transaction: string): RgReportType | null =>
  sheet.includes("입출고") || transaction.includes("입출고") ? "warehousing"
    : sheet.includes("배송") || transaction.includes("배송") ? "shipping" : null;

/** 여러 시트를 읽어 종류를 알아내고 줄로 바꾼다. 옵션ID 머리글이 없는 시트(안내·요약)는 건너뛴다. */
export function parseRgSettlement(sheets: { sheet: string; data: Cell[][] }[]): RgParseResult {
  const lines: RgSettlementLine[] = [];
  const used: string[] = [];
  let kind: RgParseResult["kind"] | null = null;
  const seen = new Map<string, number>();
  const skipped: string[] = [];
  const incomplete = new Set<string>();
  for (const { sheet, data } of sheets) {
    const found = findHeader(data);
    if (!found) continue;
    const { names, dataStart } = found;
    const col = (...wanted: string[]) => names.findIndex((name) => wanted.includes(name));
    const isFee = names.includes("판매수수료");
    const isLogistics = names.includes("발생비용a") || names.includes("발생비용");
    if (!isFee && !isLogistics) continue;
    const sheetKind = isFee ? "fee" : "warehousing_shipping";
    if (kind && kind !== sheetKind) throw new Error("판매 수수료 리포트와 입출고비/배송비 리포트가 한 파일에 섞여 있어요. 따로 올려 주세요.");
    kind = sheetKind;
    used.push(sheet);
    const c = {
      order: col("주문id"), shipment: col("배송id"), option: col("옵션id"), product: col("등록상품명"), optionName: col("옵션명"),
      transaction: col("거래유형"), settlement: col("정산유형"), quantity: col("판매수량b", "판매수량"),
      sales: col("판매액a*b", "판매액"), fee: col("판매수수료"), feeVat: col("판매수수료vat"),
      cost: col("발생비용a", "발생비용"), discount: col("할인가b", "할인가"), extra: col("추가비용"),
      size: col("개별포장상품사이즈"), recognized: col("매출인식일"), cycle: col("정산주기종료일"),
    };
    const required: [keyof typeof c, string][] = isFee
      ? [["order", "주문ID"], ["transaction", "거래유형"], ["quantity", "판매수량(B)"], ["sales", "판매액(A*B)"],
        ["fee", "판매수수료"], ["feeVat", "판매수수료 VAT"], ["recognized", "매출인식일"]]
      : [["order", "주문ID"], ["transaction", "거래유형"], ["quantity", "판매수량"], ["cost", "발생비용(A)"], ["recognized", "매출인식일"]];
    const missing = required.filter(([key]) => c[key] < 0).map(([, label]) => label);
    if (missing.length) throw new Error(`'${sheet}' 시트에서 ${missing.join(", ")} 열을 찾지 못했어요. 쿠팡 정산 리포트 원본 파일인지 확인해 주세요.`);

    for (let index = dataStart; index < data.length; index++) {
      const row = data[index];
      const line = index + 1;
      const rawOption = clean(row[c.option]);
      if (!rawOption || /^(합계|총계|total)$/i.test(clean(row[c.order]).replace(/\s/g, ""))) continue;
      const optionId = digits(row[c.option]);
      const rawOrder = clean(row[c.order]);
      const orderId = rawOrder ? digits(row[c.order]) : "";
      const shipmentRaw = c.shipment < 0 ? "" : clean(row[c.shipment]);
      const shipmentId = shipmentRaw ? digits(row[c.shipment]) : "";
      const transaction = clean(row[c.transaction]).slice(0, 50);
      const recognized = day(row[c.recognized]);
      const quantity = requiredAmount(row[c.quantity]);
      const optional = (column: number) => (column < 0 ? 0 : amount(row[column]));
      const values = isFee ? [requiredAmount(row[c.sales]), requiredAmount(row[c.fee]), requiredAmount(row[c.feeVat])]
        : [requiredAmount(row[c.cost]), optional(c.discount), optional(c.extra)];
      const type: RgReportType | null = isFee ? "fee" : sheetType(sheet, transaction);
      // 읽지 못한 줄은 0원으로 채우지 않고 건너뛰고 센다(가짜 0% 수수료·0원 물류비를 막기 위해).
      if (!optionId || orderId === null || shipmentId === null || !transaction || !recognized || quantity === null
        || values.some((value) => value === null) || !type) {
        skipped.push(`'${sheet}' 시트 ${line}번째 줄`);
        if (optionId) incomplete.add(optionId);
        continue;
      }
      // 정산취소 줄은 쿠팡이 양수로 줄 때도 있다고 보고 부호를 음수로 맞춘다.
      const sign = (value: number) => (transaction.includes("취소") ? -Math.abs(value) : value);
      const [a, b, x] = values as number[];
      const key = [type, orderId, shipmentId, optionId, transaction, recognized].join("|");
      const seq = seen.get(key) ?? 0;
      seen.set(key, seq + 1);
      const cycle = c.cycle < 0 ? null : day(row[c.cycle]);
      lines.push({
        report_type: type, order_id: orderId, shipment_id: shipmentId, vendor_item_id: optionId, transaction_type: transaction,
        recognized_on: recognized, seq,
        settlement_type: c.settlement < 0 ? null : clean(row[c.settlement]).slice(0, 20) || null,
        product_name: c.product < 0 ? "" : clean(row[c.product]).slice(0, 500),
        option_name: c.optionName < 0 ? "" : clean(row[c.optionName]).slice(0, 500),
        quantity: sign(quantity),
        sales_amount: isFee ? sign(a) : null,
        fee_won: isFee ? sign(b + x) : null,
        fee_vat_won: isFee ? sign(x) : null,
        cost_won: isFee ? null : sign(a - b + x),
        size_tier: c.size < 0 ? null : clean(row[c.size]).slice(0, 20) || null,
        cycle_end: cycle,
      });
    }
  }
  if (!kind) {
    throw new Error("로켓그로스 정산 리포트에서 옵션ID 머리글을 찾지 못했어요. Wing → 정산 → 로켓그로스 정산현황에서 받은 판매 수수료 리포트나 입출고비/배송비 리포트를 올려 주세요.");
  }
  if (!lines.length) {
    throw new Error(skipped.length ? `읽을 수 있는 정산 줄이 없어요. 읽지 못한 줄 ${skipped.length}개(${skipped.slice(0, 3).join(", ")}).`
      : "리포트에 정산 줄이 없어요.");
  }
  if (lines.length > 100_000) throw new Error("한 번에 10만 줄까지 올릴 수 있어요. 기간을 나눠 받아 주세요.");
  return { kind, lines, sheets: used, skipped: skipped.length, skippedExamples: skipped.slice(0, 5), incompleteOptions: [...incomplete].sort() };
}

const safe = (value: unknown) => Number.isSafeInteger(value);
const safeOrNull = (value: unknown) => value === null || safe(value);
const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max;

/** 서버에서 저장 전에 한 줄씩 확인한다. */
export function validRgLine(line: RgSettlementLine) {
  if (!line || !["fee", "warehousing", "shipping"].includes(line.report_type)) return false;
  const fee = line.report_type === "fee";
  return typeof line.order_id === "string" && /^\d{0,30}$/.test(line.order_id)
    && typeof line.shipment_id === "string" && /^\d{0,30}$/.test(line.shipment_id)
    && typeof line.vendor_item_id === "string" && /^\d{1,30}$/.test(line.vendor_item_id)
    && text(line.transaction_type, 50) && line.transaction_type.length > 0 && validDay(line.recognized_on)
    && Number.isInteger(line.seq) && line.seq >= 0 && line.seq < 10_000
    && (line.settlement_type === null || text(line.settlement_type, 20))
    && text(line.product_name, 500) && text(line.option_name, 500)
    && Number.isInteger(line.quantity) && Math.abs(line.quantity) <= 2_147_483_647
    && (fee ? safe(line.sales_amount) && safe(line.fee_won) && safe(line.fee_vat_won) && line.cost_won === null
      : line.sales_amount === null && line.fee_won === null && line.fee_vat_won === null && safe(line.cost_won))
    && safeOrNull(line.sales_amount)
    && (line.size_tier === null || text(line.size_tier, 20))
    && (line.cycle_end === null || validDay(line.cycle_end));
}

/** 서버에서 업로드 기록을 만들기 전에 확인한다. */
export function validRgUpload(upload: Omit<RgUpload, "upload_id" | "saved_lines" | "uploaded_at">) {
  return Boolean(upload) && ["fee", "warehousing_shipping"].includes(upload.report_kind)
    && (upload.cycle_end === null || validDay(upload.cycle_end))
    && typeof upload.file_hash === "string" && /^[0-9a-f]{64}$/.test(upload.file_hash)
    && text(upload.file_name, 200)
    && Number.isInteger(upload.expected_lines) && upload.expected_lines >= 1 && upload.expected_lines <= 100_000
    && Number.isInteger(upload.skipped_lines) && upload.skipped_lines >= 0 && upload.skipped_lines <= 1_000_000
    && Array.isArray(upload.incomplete_options) && upload.incomplete_options.length <= 10_000
    && upload.incomplete_options.every((id) => typeof id === "string" && /^\d{1,30}$/.test(id));
}

/** 가장 늦은 정산주기(종료일). 업로드 기록에 쓴다. */
export const latestCycleEnd = (lines: RgSettlementLine[]) =>
  lines.reduce<string | null>((last, line) => (line.cycle_end && (!last || line.cycle_end > last) ? line.cycle_end : last), null);

export const partialUpload = (upload: Pick<RgUpload, "expected_lines" | "saved_lines">) => upload.saved_lines < upload.expected_lines;

/**
 * 자료가 모자란 옵션: 읽지 못한 줄이 있었던 옵션 + 일부만 저장된 업로드에 들어 있는 옵션.
 * 이 옵션들은 '판매비용에 쓸 수 있는 값'을 만들지 않는다.
 */
export function incompleteRgOptions(lines: RgSettlementLine[], uploads: RgUpload[]) {
  const partial = new Set(uploads.filter(partialUpload).map((u) => u.upload_id));
  const used = new Set(lines.map((line) => line.upload_id).filter(Boolean));
  const options = new Set<string>();
  for (const upload of uploads) if (used.has(upload.upload_id)) upload.incomplete_options.forEach((id) => options.add(id));
  for (const line of lines) if (line.upload_id && partial.has(line.upload_id)) options.add(line.vendor_item_id);
  return options;
}

export type RgOptionCosts = {
  vendorItemId: string;
  name: string;
  /** 판매 수수료 리포트의 판매수량 합(취소 차감). 수수료 리포트가 없으면 입출고비 리포트의 수량 */
  quantity: number;
  salesAmount: number;
  feePctVatExcluded: number | null;
  feePctVatIncluded: number | null;
  warehousingPerUnitVatExcluded: number | null;
  shippingPerUnitVatExcluded: number | null;
  /** 개당 입출고비 + 배송비(부가세 별도). 둘 중 하나라도 자료가 없으면 null */
  logisticsPerUnitVatExcluded: number | null;
  lines: number;
  /** false면 읽지 못한 줄이나 일부만 저장된 업로드가 있어 값을 판매비용에 쓰면 안 된다 */
  complete: boolean;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * 기간(매출인식일 from~to, 양 끝 포함) 안의 정산 줄로 옵션별 실제 수수료율과 개당 물류비를 구한다.
 * - 수수료율 = 판매수수료 ÷ 판매액(A*B) × 100. 부가세 별도는 VAT 열을 뺀 값, 포함은 더한 값.
 * - 개당 입출고비 = 입출고비 합 ÷ 입출고비 줄의 판매수량 합, 개당 배송비도 같은 방식(부가세 별도, 리포트 금액 그대로).
 * - 판매비용 화면(option_cost_rules)의 수수료율(부가세 별도)과 개당 물류비(부가세 별도 체크)에 그대로 넣을 수 있는 값이다.
 */
export function observedRgCosts(lines: RgSettlementLine[], from: string, to: string,
  incompleteOptions: Iterable<string> = []): RgOptionCosts[] {
  const incomplete = new Set(incompleteOptions);
  type Sum = { name: string; feeQty: number; sales: number; fee: number; vat: number; whQty: number; wh: number; shQty: number; sh: number; lines: number; hasFee: boolean; hasWh: boolean; hasSh: boolean };
  const byOption = new Map<string, Sum>();
  for (const line of lines) {
    if (line.recognized_on < from || line.recognized_on > to) continue;
    const sum = byOption.get(line.vendor_item_id) ?? { name: "", feeQty: 0, sales: 0, fee: 0, vat: 0, whQty: 0, wh: 0, shQty: 0, sh: 0,
      lines: 0, hasFee: false, hasWh: false, hasSh: false };
    byOption.set(line.vendor_item_id, sum);
    sum.lines++;
    if (!sum.name) sum.name = [line.product_name, line.option_name].filter(Boolean).join(" ");
    if (line.report_type === "fee") {
      sum.hasFee = true;
      sum.feeQty += line.quantity;
      sum.sales += line.sales_amount ?? 0;
      sum.fee += line.fee_won ?? 0;
      sum.vat += line.fee_vat_won ?? 0;
    } else if (line.report_type === "warehousing") {
      sum.hasWh = true;
      sum.whQty += line.quantity;
      sum.wh += line.cost_won ?? 0;
    } else {
      sum.hasSh = true;
      sum.shQty += line.quantity;
      sum.sh += line.cost_won ?? 0;
    }
  }
  return [...byOption].map(([vendorItemId, s]) => {
    const warehousing = s.hasWh && s.whQty > 0 ? Math.round(s.wh / s.whQty) : null;
    const shipping = s.hasSh && s.shQty > 0 ? Math.round(s.sh / s.shQty) : null;
    return {
      vendorItemId, name: s.name, quantity: s.hasFee ? s.feeQty : s.whQty, salesAmount: s.sales,
      feePctVatExcluded: s.hasFee && s.sales > 0 ? round2(((s.fee - s.vat) / s.sales) * 100) : null,
      feePctVatIncluded: s.hasFee && s.sales > 0 ? round2((s.fee / s.sales) * 100) : null,
      warehousingPerUnitVatExcluded: warehousing, shippingPerUnitVatExcluded: shipping,
      logisticsPerUnitVatExcluded: warehousing === null || shipping === null ? null : warehousing + shipping,
      lines: s.lines,
      complete: !incomplete.has(vendorItemId),
    };
  }).sort((a, b) => b.quantity - a.quantity || a.vendorItemId.localeCompare(b.vendorItemId));
}

/**
 * '판매비용에 쓸 수 있는 값': 자료가 온전한 옵션만, 값이 있는 칸만 남긴다.
 * 판매가 0개 이하이거나 판매액이 0 이하인 옵션의 수수료율은 이미 null이다.
 */
export function usableRgSuggestions(costs: RgOptionCosts[]) {
  return costs.filter((o) => o.complete && o.quantity > 0
    && (o.feePctVatExcluded !== null || o.logisticsPerUnitVatExcluded !== null));
}
