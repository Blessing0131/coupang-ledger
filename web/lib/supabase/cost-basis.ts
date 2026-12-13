import type { FxRow, ManualCost, OptionLink, SkuUnitCost, WeeklyRate } from "@/lib/unit-cost";
import { fetchAll, missingRelation } from "./read";
import type { signedInClient } from "./server";

type Client = Awaited<ReturnType<typeof signedInClient>>;

const shift = (day: string, delta: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);

/**
 * 원가 기준(확정 매입 이동평균)과 일별 환율 계산에 필요한 자료.
 * installed = false 이면 cost_basis.sql 실행 전이라 매입 평균·일별 환율이 비어 있다(직접 입력 원가와 주간 환율은 읽는다).
 * fxFrom: 이 날짜부터의 일별 환율을 읽는다(시장 환율을 거슬러 찾을 수 있게 7일 더 앞부터).
 */
export async function loadCostBasis(db: Client, fxFrom: string) {
  const [skuCosts, fx] = await Promise.all([
    db.from("sku_unit_costs").select("sku,effective_from,unit_cost_won,total_quantity,latest_unit_cny,latest_fee_per_unit,latest_freight_per_unit,latest_purchase_rate,latest_purchased_on")
      .order("sku").order("effective_from").limit(5000),
    db.from("fx_daily").select("day,source,krw_per_cny,provider").gte("day", shift(fxFrom, -7)).order("day").limit(2000),
  ]);
  const installed = !missingRelation(skuCosts.error) && !missingRelation(fx.error);
  if (skuCosts.error && !missingRelation(skuCosts.error)) throw skuCosts.error;
  if (fx.error && !missingRelation(fx.error)) throw fx.error;

  const [options, manualCosts, weekly] = await Promise.all([
    db.from("stock_options").select(installed ? "vendor_item_id,sku,grade" : "vendor_item_id,sku"),
    fetchAll<ManualCost>((a, b) => db.from("product_costs").select("vendor_item_id,unit_cost,effective_from")
      .order("vendor_item_id").order("effective_from").range(a, b)),
    db.from("weekly_exchange_rates").select("valid_from,valid_to,krw_per_cny,source").order("valid_from", { ascending: false }).limit(200),
  ]);
  if (options.error && !missingRelation(options.error)) throw options.error;
  if (weekly.error && !missingRelation(weekly.error)) throw weekly.error;

  return {
    installed,
    options: (options.data ?? []) as unknown as OptionLink[],
    skuCosts: installed ? (skuCosts.data ?? []) as SkuUnitCost[] : [],
    manualCosts: manualCosts.map((c) => ({ ...c, unit_cost: Number(c.unit_cost), effective_from: String(c.effective_from).slice(0, 10) })),
    fx: installed ? ((fx.data ?? []) as FxRow[]).map((r) => ({ ...r, krw_per_cny: Number(r.krw_per_cny) })) : [],
    weekly: ((weekly.data ?? []) as WeeklyRate[]).map((w) => ({ ...w, krw_per_cny: Number(w.krw_per_cny) })),
  };
}
