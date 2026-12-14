/**
 * 옵션별 판매비용(판매수수료·물류비·포장비) 계산.
 *
 * - 수수료율: 사용자가 입력한 값이 있으면 그 값, 없으면 쿠팡 매출내역 API의 serviceFeeRatio(부가세 별도).
 * - 물류비(로켓그로스 입출고·배송, 판매자배송 택배비): 쿠팡 API로 받을 수 없어 사용자가 입력한다.
 * - 값이 없으면 0원으로 계산하지 않고 missing 에 담는다(화면에서 '원가·비용 입력 필요').
 * - 판매비용 금액은 부가세 포함으로 맞춘다. 쿠팡 수수료율은 부가세 별도이므로 1.1을 곱한다.
 *
 * 이 파일은 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

export type FeeRate = { vendor_item_id: string; fee_pct: number; first_seen: string; last_seen: string };
export type CostRule = {
  vendor_item_id: string;
  effective_from: string;
  fee_pct: number | null;
  logistics_won: number | null;
  packing_won: number;
  vat_excluded: boolean;
  memo?: string | null;
  saved_at?: string;
};
export type SellingCost = {
  feePct: number | null;
  feeSource: "manual" | "coupang" | null;
  coupangFee: { pct: number; firstSeen: string; lastSeen: string } | null;
  logisticsWon: number | null;
  packingWon: number;
  vatExcluded: boolean;
  ruleFrom: string | null;
  missing: ("fee" | "logistics")[];
};

const VAT = 1.1;

/** 그날 쿠팡이 적용한 수수료율. 그날을 포함하는 기간 → 그 전 마지막 기간 → 가장 이른 기간 순으로 찾는다. */
export function coupangFeeOn(rates: FeeRate[], vendorItemId: string, day: string) {
  const own = rates.filter((r) => r.vendor_item_id === vendorItemId);
  if (!own.length) return null;
  const covering = own.filter((r) => r.first_seen <= day && day <= r.last_seen)
    .sort((a, b) => b.first_seen.localeCompare(a.first_seen))[0];
  const before = own.filter((r) => r.last_seen < day).sort((a, b) => b.last_seen.localeCompare(a.last_seen))[0];
  const earliest = [...own].sort((a, b) => a.first_seen.localeCompare(b.first_seen))[0];
  const hit = covering ?? before ?? earliest;
  return { pct: Number(hit.fee_pct), firstSeen: hit.first_seen, lastSeen: hit.last_seen };
}

/** 그날 적용되는 사용자 입력 규칙(적용 시작일이 그날 이전인 것 중 가장 늦은 것). */
export function ruleOn(rules: CostRule[], vendorItemId: string, day: string) {
  return rules.filter((r) => r.vendor_item_id === vendorItemId && r.effective_from <= day)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0] ?? null;
}

export function sellingCostOn(vendorItemId: string, day: string, rules: CostRule[], rates: FeeRate[]): SellingCost {
  const rule = ruleOn(rules, vendorItemId, day);
  const coupangFee = coupangFeeOn(rates, vendorItemId, day);
  const manualFee = rule?.fee_pct ?? null;
  const feePct = manualFee ?? coupangFee?.pct ?? null;
  const logisticsWon = rule?.logistics_won ?? null;
  const missing: SellingCost["missing"] = [];
  if (feePct === null) missing.push("fee");
  if (logisticsWon === null) missing.push("logistics");
  return {
    feePct: feePct === null ? null : Number(feePct),
    feeSource: manualFee !== null ? "manual" : coupangFee ? "coupang" : null,
    coupangFee,
    logisticsWon: logisticsWon === null ? null : Number(logisticsWon),
    packingWon: Number(rule?.packing_won ?? 0),
    vatExcluded: rule?.vat_excluded ?? true,
    ruleFrom: rule?.effective_from ?? null,
    missing,
  };
}

/** 매출·수량에 대한 판매비용(원, 부가세 포함). 모르는 항목이 있으면 total 은 null. */
export function sellingCostWon(revenue: number, quantity: number, cost: SellingCost) {
  const fee = cost.feePct === null ? null : Math.round(revenue * cost.feePct / 100 * VAT);
  const logistics = cost.logisticsWon === null ? null
    : Math.round(cost.logisticsWon * quantity * (cost.vatExcluded ? VAT : 1));
  const packing = cost.packingWon * quantity;
  return { fee, logistics, packing, total: fee === null || logistics === null ? null : fee + logistics + packing };
}

/** Wing 판매 파일(daily_reports 의 sales_items) 한 줄 중 옵션 찾기에 쓰는 부분 */
export type WingReportRow = {
  report_date: string;
  sales_items?: { vendorItemId?: unknown; name?: unknown; productName?: unknown; channel?: unknown }[] | null;
};
export type WingOption = { vendorItemId: string; name: string; lastSeen: string; channels: ("seller" | "growth")[] };

/**
 * Wing 판매 파일에만 있는 옵션(주문·상품 목록에 아직 없는 것)도 판매비용 화면 카드와 붙여넣기 '찾음'에 넣기 위해
 * 파일 줄에서 옵션 ID·이름·마지막 판매일·판매방식을 모은다. 이름은 가장 최근 파일의 '상품명, 옵션명'.
 */
/**
 * 상품·옵션 이름으로 반품 재판매 옵션인지 본다: '반품 재판매'·'재판매'가 들어 있거나,
 * Wing 판매 파일의 옵션명이 쿠팡 내부 8자리 숫자(로켓그로스 반품 재판매 옵션)이면 그렇다.
 */
export function resaleByName(names: (string | null | undefined)[]) {
  return names.some((name) => {
    const text = String(name ?? "").trim();
    return /재판매/.test(text) || /^\d{8}$/.test(text);
  });
}

export function wingSoldOptions(reports: WingReportRow[]): WingOption[] {
  const options = new Map<string, WingOption>();
  for (const report of [...reports].sort((a, b) => a.report_date.localeCompare(b.report_date))) {
    for (const item of report.sales_items ?? []) {
      const id = String(item?.vendorItemId ?? "").trim();
      if (!/^\d{1,30}$/.test(id)) continue;
      const product = String(item.productName ?? "").trim();
      const option = String(item.name ?? "").trim();
      const name = product && option && !option.startsWith(product) ? `${product}, ${option}` : option || product;
      const prev = options.get(id);
      const channels = new Set(prev?.channels ?? []);
      if (item.channel === "seller" || item.channel === "growth") channels.add(item.channel);
      options.set(id, { vendorItemId: id, name: name || prev?.name || "", lastSeen: report.report_date, channels: [...channels].sort() });
    }
  }
  return [...options.values()];
}
