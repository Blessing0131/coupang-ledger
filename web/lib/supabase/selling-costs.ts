import type { CostRule, FeeRate } from "@/lib/selling-costs";
import { fetchAll, missingRelation, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

export type CostChannel = "seller" | "growth";
export type CostOption = {
  vendorItemId: string; name: string; lastSeen: string | null; channels: CostChannel[];
  /** 오늘 적용되는 직접 입력 원가 */ unitCost: number | null;
  /** 재고 상품(SKU)에 연결돼 매입 원가를 쓰는지 */ stockSku: string | null;
};

const RECENT_DAYS = 180;

/** 판매비용 화면에 필요한 자료. 판매비용 표가 아직 없으면 null. */
export async function loadSellingCosts() {
  const db = await signedInClient();
  const today = todayKst();
  const since = new Date(Date.parse(today + "T00:00:00Z") - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);

  const rules = await db.from("option_cost_rules")
    .select("vendor_item_id,effective_from,fee_pct,logistics_won,packing_won,vat_excluded,memo,saved_at")
    .order("vendor_item_id").order("effective_from");
  if (missingRelation(rules.error)) return null;
  if (rules.error) throw rules.error;

  const state = await db.from("app_state").select("value").eq("key", "mode").maybeSingle();
  const source = state.data?.value === "mock" ? "mock" : "api";
  const rates = await fetchAll<FeeRate>((from, to) => db.from("option_fee_rates")
    .select("vendor_item_id,fee_pct,first_seen,last_seen").eq("source", source).order("vendor_item_id").range(from, to));
  const products = await fetchAll<{ vendor_item_id: string; product_name: string; last_seen: string }>((from, to) =>
    db.from("products").select("vendor_item_id,product_name,last_seen").order("vendor_item_id").range(from, to));
  const orders = await fetchAll<{ vendor_item_id: string; source: string }>((from, to) =>
    db.from("orders").select("vendor_item_id,source").in("source", ["api", "mock", "rocket_growth_api", "mock_rocket_growth"])
      .gte("ordered_at", since).order("order_item_key").range(from, to));
  const stockOptions = await db.from("stock_options").select("vendor_item_id,channel,sku");
  const unitCosts = await fetchAll<{ vendor_item_id: string; unit_cost: number; effective_from: string }>((from, to) =>
    db.from("product_costs").select("vendor_item_id,unit_cost,effective_from").order("vendor_item_id").range(from, to));
  if (stockOptions.error && !missingRelation(stockOptions.error)) throw stockOptions.error;

  const channels = new Map<string, Set<CostChannel>>();
  const addChannel = (id: string, channel: CostChannel) => channels.set(id, (channels.get(id) ?? new Set()).add(channel));
  for (const order of orders) {
    if (order.source.startsWith("mock") !== (source === "mock")) continue;
    addChannel(order.vendor_item_id, order.source === "api" || order.source === "mock" ? "seller" : "growth");
  }
  for (const option of stockOptions.data ?? []) addChannel(option.vendor_item_id, option.channel === "growth" ? "growth" : "seller");

  const costRules = (rules.data ?? []) as CostRule[];
  const names = new Map(products.map((p) => [p.vendor_item_id, p]));
  const ids = new Set([
    ...products.filter((p) => p.last_seen >= since).map((p) => p.vendor_item_id),
    ...costRules.map((r) => r.vendor_item_id),
    ...(stockOptions.data ?? []).map((o) => o.vendor_item_id),
  ]);
  const options: CostOption[] = [...ids].filter((id) => /^\d+$/.test(id)).map((id) => ({
    vendorItemId: id,
    name: names.get(id)?.product_name || "상품명 자료 없음",
    lastSeen: names.get(id)?.last_seen ?? null,
    channels: [...(channels.get(id) ?? [])].sort(),
    unitCost: unitCosts.filter((c) => c.vendor_item_id === id && String(c.effective_from).slice(0, 10) <= today)
      .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))
      .map((c) => Number(c.unit_cost))[0] ?? null,
    stockSku: (stockOptions.data ?? []).find((o) => o.vendor_item_id === id)?.sku ?? null,
  }));
  return { today, options, rules: costRules, rates };
}
