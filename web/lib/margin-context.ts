/**
 * 마진 계산(margin.ts)에 넘길 MarginContext 를 만든다. 한 화면에서 한 번 만들고, 같은 (옵션, 날짜)는 한 번만 찾는다.
 * 표가 없어 빈 목록을 넘기면 모든 줄이 '마진 계산 대기'가 된다(0원으로 계산하지 않음).
 */
import type { MarginContext, VatView } from "./margin.ts";
import { sellingCostOn, sellingCostWon, type CostRule, type FeeRate, type SellingCost } from "./selling-costs.ts";
import { unitCostOn, type CostContext, type Grade, type UnitCost } from "./unit-cost.ts";

export type MarginData = { rules: CostRule[]; rates: FeeRate[]; basis: CostContext };

export const EMPTY_MARGIN_DATA: MarginData = {
  rules: [], rates: [], basis: { options: [], skuCosts: [], manualCosts: [], fx: [], weekly: [] },
};

export function marginContext(data: MarginData, vat: VatView = "in"): MarginContext {
  const selling = new Map<string, SellingCost>();
  const units = new Map<string, UnitCost>();
  const grades = new Map(data.basis.options.map((o) => [o.vendor_item_id, (o.grade ?? null) as Grade | null]));
  return {
    vat,
    sellingCostWon,
    sellingCost(id, day) {
      const key = id + "|" + day;
      if (!selling.has(key)) selling.set(key, sellingCostOn(id, day, data.rules, data.rates));
      return selling.get(key)!;
    },
    unitCost(id, day) {
      const key = id + "|" + day;
      if (!units.has(key)) units.set(key, unitCostOn(id, day, data.basis));
      return units.get(key)!;
    },
    grade: (id) => grades.get(id) ?? null,
  };
}
