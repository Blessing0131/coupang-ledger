import type { CostRule, FeeRate } from "@/lib/selling-costs";
import { GRADE_NAMES, unitCostOn, type Grade } from "@/lib/unit-cost";
import { loadCostBasis } from "@/lib/supabase/cost-basis";
import { fetchAll, fetchAllIfExists, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

export type CostChannel = "seller" | "growth";
export type CostOption = {
  vendorItemId: string; name: string; lastSeen: string | null; channels: CostChannel[];
  /** 오늘 적용되는 직접 입력 원가 */ unitCost: number | null;
  /** 재고 상품(SKU)에 연결돼 매입 원가를 쓰는지 */ stockSku: string | null;
  /** 반품 재판매 등급(재고 연결 옵션만) */ grade: string | null;
};

const RECENT_DAYS = 180;

type Client = Awaited<ReturnType<typeof signedInClient>>;

/** 붙여넣기 일괄 입력에서 '찾음'으로 보는 옵션: 수집된 상품 전체 + 재고 연결 옵션 + 판매비용을 넣은 옵션. */
export async function knownOptionIds(db: Client) {
  const [products, stockOptions, rules] = await Promise.all([
    fetchAll<{ vendor_item_id: string }>((a, b) => db.from("products").select("vendor_item_id").order("vendor_item_id").range(a, b)),
    fetchAllIfExists<{ vendor_item_id: string }>((a, b) => db.from("stock_options").select("vendor_item_id")
      .order("vendor_item_id").range(a, b)),
    fetchAllIfExists<{ vendor_item_id: string }>((a, b) => db.from("option_cost_rules").select("vendor_item_id")
      .order("vendor_item_id").order("effective_from").range(a, b)),
  ]);
  return [...new Set([...products, ...(stockOptions ?? []), ...(rules ?? [])].map((r) => r.vendor_item_id))]
    .filter((id) => /^\d{1,30}$/.test(id));
}

/** 판매비용 화면에 필요한 자료. 판매비용 표가 아직 없으면 null. */
export async function loadSellingCosts() {
  const db = await signedInClient();
  const today = todayKst();
  const since = new Date(Date.parse(today + "T00:00:00Z") - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);

  const rules = await fetchAllIfExists<CostRule>((a, b) => db.from("option_cost_rules")
    .select("vendor_item_id,effective_from,fee_pct,logistics_won,packing_won,vat_excluded,memo,saved_at")
    .order("vendor_item_id").order("effective_from").range(a, b));
  if (rules === null) return null;

  const state = await db.from("app_state").select("value").eq("key", "mode").maybeSingle();
  const source = state.data?.value === "mock" ? "mock" : "api";
  const rates = await fetchAll<FeeRate>((from, to) => db.from("option_fee_rates")
    .select("vendor_item_id,fee_pct,first_seen,last_seen").eq("source", source)
    .order("vendor_item_id").order("fee_pct").order("source").range(from, to));
  const products = await fetchAll<{ vendor_item_id: string; product_name: string; last_seen: string }>((from, to) =>
    db.from("products").select("vendor_item_id,product_name,last_seen").order("vendor_item_id").range(from, to));
  const orders = await fetchAll<{ vendor_item_id: string; source: string }>((from, to) =>
    db.from("orders").select("vendor_item_id,source").in("source", ["api", "mock", "rocket_growth_api", "mock_rocket_growth"])
      .gte("ordered_at", since).order("order_item_key").range(from, to));
  const stockOptions = { data: await fetchAllIfExists<{ vendor_item_id: string; channel: string; sku: string }>((a, b) =>
    db.from("stock_options").select("vendor_item_id,channel,sku").order("vendor_item_id").range(a, b)) };
  const basis = await loadCostBasis(db, today);

  const channels = new Map<string, Set<CostChannel>>();
  const addChannel = (id: string, channel: CostChannel) => channels.set(id, (channels.get(id) ?? new Set()).add(channel));
  for (const order of orders) {
    if (order.source.startsWith("mock") !== (source === "mock")) continue;
    addChannel(order.vendor_item_id, order.source === "api" || order.source === "mock" ? "seller" : "growth");
  }
  for (const option of stockOptions.data ?? []) addChannel(option.vendor_item_id, option.channel === "growth" ? "growth" : "seller");

  const costRules = rules;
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
    unitCost: unitCostOn(id, today, { ...basis, options: [] }).won,
    stockSku: (stockOptions.data ?? []).find((o) => o.vendor_item_id === id)?.sku ?? null,
    grade: (() => {
      const grade = basis.options.find((o) => o.vendor_item_id === id)?.grade as Grade | undefined;
      return grade ? GRADE_NAMES[grade] ?? null : null;
    })(),
  }));
  return { today, options, rules: costRules, rates, basis, knownIds: await knownOptionIds(db) };
}

/** 판매비용 규칙과 쿠팡 수수료율만. selling_costs.sql 실행 전이면 빈 목록. */
export async function loadCostRules(db: Client) {
  const rules = await fetchAllIfExists<CostRule>((a, b) => db.from("option_cost_rules")
    .select("vendor_item_id,effective_from,fee_pct,logistics_won,packing_won,vat_excluded,memo,saved_at")
    .order("vendor_item_id").order("effective_from").range(a, b));
  if (rules === null) return { installed: false, rules: [] as CostRule[], rates: [] as FeeRate[] };
  const state = await db.from("app_state").select("value").eq("key", "mode").maybeSingle();
  const source = state.data?.value === "mock" ? "mock" : "api";
  const rates = await fetchAll<FeeRate>((from, to) => db.from("option_fee_rates")
    .select("vendor_item_id,fee_pct,first_seen,last_seen").eq("source", source)
    .order("vendor_item_id").order("fee_pct").order("source").range(from, to));
  return { installed: true, rules, rates };
}
