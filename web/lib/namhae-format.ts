/**
 * 남해운송 엑셀(엑셀대량등록 양식·주문 엑셀)의 칸 이름 후보. **이 파일 한 곳만** 고치면 된다.
 *
 * 실제 양식을 아직 못 봐서 머리글 이름은 모두 **추정**(confirmed: false)이다. 같은 일을 하는 API 칸 이름 후보는
 * collector/ledger/namhae_fields.py 에 있다(docs/reference/namhae-api.md '파일을 받으면 할 일').
 * 실제 엑셀을 받으면: 화면이 '알아보지 못한 칸'으로 보여 준 머리글을 아래 headers 맨 앞에 넣고 confirmed 를 true 로,
 * 개발자 검토 모드 샘플 머리글(NAMHAE_SAMPLE_HEADERS)도 실제 양식대로 바꾼다.
 *
 * 개인정보: 수취인·연락처·주소·통관부호·메일 같은 칸(PRIVATE_HEADER)은 읽지 않는다. 값은 화면에 보여 주지도 않고(머리글 이름만),
 * 엑셀 원본은 장부 서버로 보내지 않는다(브라우저에서 읽고 매입 줄만 저장).
 *
 * 다른 파일을 가져오지 않는다(테스트·데모 샘플에서 Node로 바로 실행하기 위해).
 */

export type NamhaeExcelField = "orderNo" | "shopOrderNo" | "productCode" | "productName" | "option" | "url"
  | "quantity" | "unitPrice" | "total" | "status";

/** 앞에 있는 이름일수록 먼저 쓴다. 띄어쓰기·별표(*)·대소문자는 무시하고, 괄호 부분을 뺀 이름으로도 맞춰 본다. */
export const NAMHAE_EXCEL_FIELDS: Record<NamhaeExcelField, { label: string; confirmed: boolean; headers: string[] }> = {
  orderNo: { label: "남해운송 주문번호", confirmed: false, headers: ["주문번호", "남해주문번호", "남해운송주문번호", "접수번호", "order_no"] },
  shopOrderNo: { label: "쇼핑몰 주문번호", confirmed: false, headers: ["쇼핑몰주문번호", "오픈마켓주문번호", "shop_order_no"] },
  productCode: { label: "상품코드", confirmed: false, headers: ["상품코드", "품번", "pro_code"] },
  productName: { label: "상품명", confirmed: false, headers: ["상품명", "품명", "중문상품명", "영문상품명", "통관품명", "pro_nm"] },
  option: { label: "옵션·규격", confirmed: false, headers: ["옵션", "옵션명", "옵션정보", "색상/사이즈", "규격", "색상", "사이즈", "pro_opt"] },
  url: { label: "상품 주소", confirmed: false, headers: ["상품url", "상품주소", "상품링크", "구매링크", "구매url", "url", "링크", "pro_url"] },
  quantity: { label: "수량", confirmed: false, headers: ["수량", "주문수량", "구매수량", "개수", "qty", "pro_cnt"] },
  unitPrice: { label: "위안 단가", confirmed: false, headers: ["단가", "위안단가", "구매단가", "상품단가", "단가(위안)", "단가(cny)", "price", "pro_price"] },
  total: { label: "위안 합계", confirmed: false, headers: ["상품금액", "구매금액", "금액", "합계", "총금액", "상품금액(위안)", "pro_amt"] },
  status: { label: "남해운송 상태", confirmed: false, headers: ["진행상태", "주문상태", "상태"] },
};

/**
 * 개발자 검토 모드 샘플 엑셀의 머리글(추정 형식). 실제 양식처럼 개인정보 칸도 넣어(값은 가짜) 읽지 않는지 확인한다.
 * 값을 만드는 곳은 web/demo/sample-files.ts 의 namhaeExcelSample.
 */
export const NAMHAE_SAMPLE_HEADERS = ["주문번호", "쇼핑몰주문번호", "상품코드", "상품명", "옵션", "상품URL", "수량", "단가(위안)",
  "상품금액(위안)", "수취인명", "수취인 연락처", "수취인 주소", "개인통관고유부호", "진행상태"] as const;

/** 개인정보 칸 머리글. 상품주소·상품명처럼 '상품'으로 시작하거나 품명이면 개인정보가 아니다. */
export const PRIVATE_HEADER = /(수취인|수령인|받는\s*(분|사람)|주문자|구매자|보내는|성명|이름|연락처|전화|휴대|핸드폰|폰번호|주소|우편|개인통관|통관고유|통관부호|통관번호|주민|생년|여권|이메일|메일|송장|운송장|배송메모|요청사항|e-?mail|phone|tel|mobile|addr|zip|pccc|receiver|recipient|buyer)/i;
const NOT_PRIVATE = /^(상품|품명)|품명$/;

export function isPrivateHeader(header: string): boolean {
  const text = header.replace(/\s+/g, "");
  return PRIVATE_HEADER.test(text) && !NOT_PRIVATE.test(text);
}

const PHONE = /(?:\d{2,4}[- ]\d{3,4}[- ]\d{4}|01[016789]\d{7,8})/;
const EMAIL = /[^@\s]+@[^@\s]+\.[a-z]{2,}/i;

const normal = (text: string) => text.replace(/\s+/g, "").replace(/[*※]/g, "").toLowerCase();
const stripped = (text: string) => normal(text).replace(/\([^)]*\)|\[[^\]]*\]/g, "");

/** 그 머리글이 어느 칸인지(후보 순서 번호가 작을수록 우선). */
function matchHeader(header: string): { field: NamhaeExcelField; rank: number } | null {
  const full = normal(header);
  const short = stripped(header);
  let best: { field: NamhaeExcelField; rank: number } | null = null;
  for (const [field, spec] of Object.entries(NAMHAE_EXCEL_FIELDS) as [NamhaeExcelField, (typeof NAMHAE_EXCEL_FIELDS)[NamhaeExcelField]][]) {
    spec.headers.forEach((candidate, rank) => {
      const c = normal(candidate);
      if ((c === full || c === short || stripped(candidate) === short) && (!best || rank < best.rank)) best = { field, rank };
    });
  }
  return best;
}

// ---------- 남해운송 상품 하나를 가리키는 이름(재고 상품 연결 열쇠) ----------

/** namhae_product_links.product_code 에 넣는 값: 상품코드 → 없으면 'url:상품 주소' → 없으면 '상품명:상품명'. */
export function namhaeProductKey(item: { code?: string | null; url?: string | null; name?: string | null }): string {
  const code = (item.code ?? "").trim();
  if (code) return code.slice(0, 100);
  const url = (item.url ?? "").trim();
  if (url) return `url:${url}`.slice(0, 504);
  const name = (item.name ?? "").replace(/\s+/g, " ").trim();
  return name ? `상품명:${name}`.slice(0, 210) : "";
}

// ---------- 매입 만들기 화면의 줄 ----------

export type QuantityFrom = "namhae" | "excel";
export type PriceFrom = "namhae" | "namhae_total" | "excel" | "excel_total";

/** 남해운송 주문(수집기)이나 엑셀에서 만든 매입 줄 초안. 값이 null 이면 사용자가 직접 넣는다. */
export type DraftLine = {
  key: string;
  orderNo: string | null;
  proNo: string | null;
  name: string;
  option: string | null;
  status: string | null;
  quantity: number | null;
  quantityFrom: QuantityFrom | null;
  unitCny: string | null;
  priceFrom: PriceFrom | null;
};

export const SOURCE_NAMES: Record<QuantityFrom | PriceFrom | "typed", string> = {
  namhae: "남해운송 자료", namhae_total: "남해운송 합계 ÷ 수량", excel: "남해운송 엑셀", excel_total: "엑셀 합계 ÷ 수량", typed: "직접 입력",
};

export function readQuantity(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.replace(/[,\s개]/g, "") : "";
  if (!/^\d+(?:\.0+)?$/.test(text)) return null;
  const n = Math.round(Number(text));
  return n >= 1 && n <= 1_000_000 ? n : null;
}

/** 0 이상, 소수 넷째 자리까지의 글자(위안). ¥·元·CNY·쉼표는 무시. */
export function readCny(value: unknown): string | null {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    text = (Math.round(value * 10_000) / 10_000).toFixed(4);
  } else if (typeof value === "string") {
    text = value.replace(/[,\s¥￥元]|cny|rmb/gi, "");
  } else return null;
  if (!/^\d{1,7}(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  if (frac.replace(/0+$/, "").length > 4) return readCny(Number(text));
  const f = frac.replace(/0+$/, "");
  return f ? `${Number(whole)}.${f}` : String(Number(whole));
}

const cellText = (value: unknown) => (value === null || value === undefined ? "" : value instanceof Date
  ? value.toISOString().slice(0, 10) : String(value)).replace(/\s+/g, " ").trim();

export type NamhaeSheetResult =
  | { ok: true; lines: DraftLine[]; orders: string[]; columns: Partial<Record<NamhaeExcelField, string>>;
      ignoredPrivate: string[]; unknownHeaders: string[]; skippedRows: number }
  | { ok: false; message: string; headers: string[] };

const MAX_LINES = 500;

/**
 * 남해운송 엑셀 한 시트를 읽는다. 위 20줄 안에서 칸 이름이 가장 많이 맞는 줄을 머리글로 본다.
 * 상품(상품명·상품코드·상품 주소 중 하나)과 수량·단가·합계 중 하나가 있어야 한다. 못 찾으면 찾은 머리글을 알려 준다.
 * 개인정보 칸은 읽지 않는다(돌려주는 값에도 넣지 않음).
 */
export function parseNamhaeSheet(rows: unknown[][]): NamhaeSheetResult {
  let header = -1;
  let bestScore = 0;
  let columns: Partial<Record<NamhaeExcelField, number>> = {};
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const found: Partial<Record<NamhaeExcelField, { col: number; rank: number }>> = {};
    (rows[r] ?? []).forEach((cell, col) => {
      const text = cellText(cell);
      if (!text || isPrivateHeader(text)) return;
      const hit = matchHeader(text);
      if (hit && (!found[hit.field] || hit.rank < found[hit.field]!.rank)) found[hit.field] = { col, rank: hit.rank };
    });
    const score = Object.keys(found).length;
    if (score > bestScore) {
      bestScore = score;
      header = r;
      columns = Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v!.col]));
    }
  }
  const hasProduct = columns.productName !== undefined || columns.productCode !== undefined || columns.url !== undefined;
  const hasAmount = columns.quantity !== undefined || columns.unitPrice !== undefined || columns.total !== undefined;
  if (header < 0 || !hasProduct || !hasAmount) {
    const headers = headerGuess(rows, header);
    return {
      ok: false, headers,
      message: "남해운송 엑셀의 칸 이름을 알아보지 못했어요. 상품명(또는 상품코드·상품 주소)과 수량·단가 칸이 있어야 해요."
        + (headers.length ? ` 찾은 칸: ${headers.join(", ")}. 이 목록을 개발자에게 보내 주시면 읽을 수 있게 고쳐 드려요.` : " 머리글 줄을 찾지 못했어요. 개발자에게 엑셀 양식(빈 양식)을 보내 주세요."),
    };
  }

  const headerRow = (rows[header] ?? []).map(cellText);
  const used = new Set(Object.values(columns));
  const ignoredPrivate = headerRow.filter((h) => h && isPrivateHeader(h));
  const unknownHeaders = headerRow.filter((h, i) => h && !used.has(i) && !isPrivateHeader(h));
  const at = (row: unknown[], field: NamhaeExcelField) => (columns[field] === undefined ? undefined : row[columns[field]!]);
  const lines: DraftLine[] = [];
  let skippedRows = 0;
  for (const row of rows.slice(header + 1)) {
    if (!row || lines.length >= MAX_LINES) break;
    const name = cellText(at(row, "productName"));
    const code = cellText(at(row, "productCode"));
    const url = cellText(at(row, "url"));
    const qtyCell = at(row, "quantity");
    const priceCell = at(row, "unitPrice");
    const totalCell = at(row, "total");
    if (!name && !code && !url) {
      if ([qtyCell, priceCell, totalCell].some((v) => cellText(v))) skippedRows++;   // 합계 줄 등
      continue;
    }
    const quantity = readQuantity(qtyCell);
    let unitCny = readCny(priceCell);
    let priceFrom: PriceFrom | null = unitCny === null ? null : "excel";
    const total = readCny(totalCell);
    if (unitCny === null && total !== null && quantity) {
      unitCny = readCny(Math.round(Number(total) / quantity * 10_000) / 10_000);
      priceFrom = unitCny === null ? null : "excel_total";
    }
    const urlOk = /^https?:\/\/\S+$/.test(url) ? url : "";
    const orderNo = cellText(at(row, "orderNo")).slice(0, 30) || null;
    lines.push({
      key: namhaeProductKey({ code, url: urlOk, name }),
      orderNo, proNo: null,
      name: (name || code || urlOk).slice(0, 200),
      option: cellText(at(row, "option")).slice(0, 200) || null,
      status: cellText(at(row, "status")).slice(0, 50) || null,
      quantity, quantityFrom: quantity === null ? null : "excel",
      unitCny, priceFrom,
    });
  }
  const names = Object.fromEntries(Object.entries(columns).map(([field, col]) => [field, headerRow[col!]]));
  return {
    ok: true, lines, orders: [...new Set(lines.map((l) => l.orderNo).filter((o): o is string => Boolean(o)))],
    columns: names, ignoredPrivate, unknownHeaders, skippedRows,
  };
}

/** 머리글을 못 찾았을 때 개발자에게 보여 줄 칸 이름. 자료 줄(개인정보가 있을 수 있음)은 보여 주지 않는다. */
function headerGuess(rows: unknown[][], best: number): string[] {
  const looksLikeHeader = (row: unknown[] | undefined) => {
    const cells = (row ?? []).map(cellText).filter(Boolean);
    return cells.length >= 2 && cells.every((c) => typeof c === "string" && c.length <= 30 && !/\d{4,}/.test(c)
      && !PHONE.test(c) && !EMAIL.test(c)) ? cells : null;
  };
  const candidates = best >= 0 ? [best, ...Array.from({ length: Math.min(rows.length, 20) }, (_, i) => i)] : Array.from({ length: Math.min(rows.length, 20) }, (_, i) => i);
  for (const index of candidates) {
    const cells = looksLikeHeader(rows[index]);
    if (cells) return cells.slice(0, 30).map((c) => (isPrivateHeader(c) ? `${c}(개인정보 칸, 읽지 않음)` : c));
  }
  return [];
}

/** 엑셀 파일의 시트들 중 남해운송 칸을 알아본 첫 시트를 읽는다. 어느 시트도 못 읽으면 첫 시트의 안내를 돌려준다. */
export function parseNamhaeWorkbook(sheets: { sheet: string; data: unknown[][] }[]): NamhaeSheetResult {
  let first: NamhaeSheetResult | null = null;
  for (const { data } of sheets) {
    const result = parseNamhaeSheet(data);
    if (result.ok) return result;
    first ??= result;
  }
  return first ?? { ok: false, message: "엑셀에 시트가 없어요.", headers: [] };
}
