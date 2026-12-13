/**
 * 판매일에 적용하는 개당 원가와 그날 위안 환율.
 *
 * 개당 원가(ROADMAP D2):
 * 1. 옵션이 재고 상품(SKU)에 연결돼 있고 판매일까지 원가를 확정한 매입이 있으면
 *    → 확정 매입 이동평균(supabase/cost_basis.sql 의 sku_unit_costs). 원가를 확정한 날부터 적용.
 * 2. 없으면 사용자가 직접 넣은 원가 이력(product_costs, 옵션별 적용 시작일).
 * 3. 그것도 없고 판매일이 그 SKU의 첫 원가 확정보다 앞이면 → 첫 확정 매입의 원가를 소급해 쓴다(stock_first,
 *    '첫 확정 매입 원가(소급)'). 그때 판 물건도 그 매입분에서 나갔다고 본다(2026-12-13 개발자 결정, D2 보완).
 * 4. 모두 없으면 null(화면에서 '원가 입력 필요' 또는 연결된 SKU면 '매입 원가 확정 전'). 0원으로 계산하지 않는다.
 *
 * 그날 적용 환율: 직접 입력 > 남해운송 주간 적용환율 > 시장 환율(없는 날은 7일 안의 가장 가까운 이전 날).
 * '오늘 환율 기준 원가' = 최근 확정 매입의 위안 단가 × 그날 환율 + 개당 구매수수료 + 개당 운임·기타 입고비.
 * 과거에 확정한 원가는 매입 때의 실제 환율을 쓰므로 환율을 바꿔도 변하지 않는다.
 *
 * 금액은 부가세 포함 기준(ROADMAP D1). 매입원가는 수입 때 낸 금액 그대로다(부가세 구분 없음).
 *
 * 이 파일은 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

export type Grade = "new" | "best" | "good" | "fair" | "poor";
export const GRADE_NAMES: Record<Grade, string> = { new: "새상품", best: "최상", good: "상", fair: "중", poor: "하" };
export const GRADES = Object.keys(GRADE_NAMES) as Grade[];

export type SkuUnitCost = {
  sku: string;
  effective_from: string;
  unit_cost_won: number;
  total_quantity: number;
  latest_unit_cny: number | null;
  latest_fee_per_unit: number | null;
  latest_freight_per_unit: number | null;
  latest_purchase_rate?: number | null;
  latest_purchased_on?: string | null;
};
export type OptionLink = { vendor_item_id: string; sku: string; grade?: Grade | null };
export type ManualCost = { vendor_item_id: string; unit_cost: number; effective_from: string };
export type FxRow = {
  day: string; source: "market" | "manual"; krw_per_cny: number; provider?: string | null;
  /** 직접 입력할 때 적은 메모(예: 은행 송금 환율) */ memo?: string | null;
};
export type WeeklyRate = { valid_from: string; valid_to: string; krw_per_cny: number; source?: string };

export type CostContext = {
  options: OptionLink[];
  skuCosts: SkuUnitCost[];
  manualCosts: ManualCost[];
  fx: FxRow[];
  weekly: WeeklyRate[];
};

export type UnitCost = {
  won: number | null;
  source: "stock_avg" | "manual" | "stock_first" | null;
  sku: string | null;
  effectiveFrom: string | null;
};
export type RateSource = "manual" | "weekly" | "market";
export type AppliedRate = { rate: number | null; source: RateSource | null; rateDay: string | null };

/** 시장 환율이 없는 날(주말·공휴일)에 거슬러 찾는 최대 일수 */
export const MARKET_FALLBACK_DAYS = 7;

export const RATE_SOURCE_NAMES: Record<RateSource, string> = {
  manual: "직접 입력", weekly: "남해운송 주간 환율", market: "시장 환율",
};

const day10 = (value: string) => String(value).slice(0, 10);

function shiftDay(day: string, delta: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);
}

/** 그날까지 확정된 SKU 이동평균 줄(가장 늦은 것). */
export function skuCostOn(sku: string, day: string, skuCosts: SkuUnitCost[]) {
  let hit: SkuUnitCost | null = null;
  for (const row of skuCosts) {
    const from = day10(row.effective_from);
    if (row.sku !== sku || from > day) continue;
    if (!hit || from > day10(hit.effective_from)) hit = row;
  }
  return hit;
}

export function unitCostOn(vendorItemId: string, day: string, ctx: CostContext): UnitCost {
  const sku = ctx.options.find((o) => o.vendor_item_id === vendorItemId)?.sku ?? null;
  if (sku) {
    const avg = skuCostOn(sku, day, ctx.skuCosts);
    if (avg) return { won: Number(avg.unit_cost_won), source: "stock_avg", sku, effectiveFrom: day10(avg.effective_from) };
  }
  let manual: ManualCost | null = null;
  for (const row of ctx.manualCosts) {
    const from = day10(row.effective_from);
    if (row.vendor_item_id !== vendorItemId || from > day) continue;
    if (!manual || from > day10(manual.effective_from)) manual = row;
  }
  if (manual) return { won: Number(manual.unit_cost), source: "manual", sku, effectiveFrom: day10(manual.effective_from) };
  if (sku) {
    let first: SkuUnitCost | null = null;
    for (const row of ctx.skuCosts) {
      if (row.sku !== sku) continue;
      if (!first || day10(row.effective_from) < day10(first.effective_from)) first = row;
    }
    if (first) return { won: Number(first.unit_cost_won), source: "stock_first", sku, effectiveFrom: day10(first.effective_from) };
  }
  return { won: null, source: null, sku, effectiveFrom: null };
}

export function appliedRate(day: string, ctx: Pick<CostContext, "fx" | "weekly">): AppliedRate {
  const manual = ctx.fx.find((r) => r.source === "manual" && day10(r.day) === day);
  if (manual) return { rate: Number(manual.krw_per_cny), source: "manual", rateDay: day };
  const weekly = ctx.weekly.filter((w) => day10(w.valid_from) <= day && day <= day10(w.valid_to))
    .sort((a, b) => day10(b.valid_from).localeCompare(day10(a.valid_from)))[0];
  if (weekly) return { rate: Number(weekly.krw_per_cny), source: "weekly", rateDay: day10(weekly.valid_from) };
  const earliest = shiftDay(day, -(MARKET_FALLBACK_DAYS - 1));
  let market: FxRow | null = null;
  for (const row of ctx.fx) {
    const at = day10(row.day);
    if (row.source !== "market" || at > day || at < earliest) continue;
    if (!market || at > day10(market.day)) market = row;
  }
  if (market) return { rate: Number(market.krw_per_cny), source: "market", rateDay: day10(market.day) };
  return { rate: null, source: null, rateDay: null };
}

/** 최근 확정 매입의 위안 단가를 그날 환율로 다시 계산한 개당 원가(원). 환율이나 매입이 없으면 won = null. */
export function fxUnitCost(sku: string, day: string, ctx: CostContext) {
  const lot = skuCostOn(sku, day, ctx.skuCosts);
  const applied = appliedRate(day, ctx);
  const cny = lot?.latest_unit_cny ?? null;
  const fee = Number(lot?.latest_fee_per_unit ?? 0);
  const freight = Number(lot?.latest_freight_per_unit ?? 0);
  const won = cny === null || applied.rate === null ? null : Number(cny) * applied.rate + fee + freight;
  return {
    won, rate: applied.rate, rateSource: applied.source, rateDay: applied.rateDay,
    cny: cny === null ? null : Number(cny), feePerUnit: fee, freightPerUnit: freight,
    purchaseRate: lot?.latest_purchase_rate == null ? null : Number(lot.latest_purchase_rate),
  };
}
