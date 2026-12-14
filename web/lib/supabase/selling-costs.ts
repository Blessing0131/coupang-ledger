import { resaleByName, wingSoldOptions, type CostRule, type FeeRate, type WingOption, type WingReportRow } from "@/lib/selling-costs";
import { GRADE_NAMES, unitCostOn, type Grade } from "@/lib/unit-cost";
import { loadCostBasis } from "@/lib/supabase/cost-basis";
import { fetchAll, fetchAllIfExists, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

export type CostChannel = "seller" | "growth";
export type CostOption = {
  vendorItemId: string; name: string;
  /**
   * 마지막으로 실제로 팔린 날(서울 날짜): 주문의 주문일과 Wing 판매 파일의 날짜 중 늦은 날.
   * products.last_seen 은 수집기가 그 옵션을 본 날(수집한 날)이라 판매일이 아니므로 쓰지 않는다.
   */
  lastSold: string | null;
  channels: CostChannel[];
  /** 오늘 적용되는 직접 입력 원가 */ unitCost: number | null;
  /** 재고 상품(SKU)에 연결돼 매입 원가를 쓰는지 */ stockSku: string | null;
  /** 화면에 보일 등급 이름(재고 연결 옵션만). 이름은 반품 재판매인데 등급이 새상품이면 null(등급 미지정) */ grade: string | null;
  /** 상품·옵션 이름이 반품 재판매로 보이는데 등급을 정하지 않았다(재고 연결 안 함 또는 등급 '새상품') */
  gradeUnset: boolean;
};

const RECENT_DAYS = 180;

type Client = Awaited<ReturnType<typeof signedInClient>>;
type RecentOrder = { vendor_item_id: string; source: string; ordered_at: string };
type Recent = { orders: RecentOrder[]; wing: WingOption[] };

const kstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);
const sinceDays = (today: string, days: number) => new Date(Date.parse(today + "T00:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);

/** 최근 판매 옵션: 주문(1000줄 넘어도 끝까지)과 Wing 판매 파일(주문·상품 목록에 없는 옵션도 있음). */
async function recentSales(db: Client, since: string): Promise<Recent> {
  const [orders, reports] = await Promise.all([
    fetchAll<RecentOrder>((from, to) =>
      db.from("orders").select("vendor_item_id,source,ordered_at").in("source", ["api", "mock", "rocket_growth_api", "mock_rocket_growth"])
        .gte("ordered_at", since).order("order_item_key").range(from, to)),
    fetchAllIfExists<WingReportRow>((a, b) => db.from("daily_reports").select("report_date,sales_items")
      .like("source", "wing_%").gte("report_date", since).order("report_date").order("source").range(a, b)),
  ]);
  return { orders, wing: wingSoldOptions(reports ?? []) };
}

/**
 * 붙여넣기 일괄 입력에서 '찾음'으로 보는 옵션: 수집된 상품 전체 + 최근 180일 주문·Wing 판매 파일의 옵션
 * + 재고 연결 옵션 + 판매비용을 넣은 옵션.
 */
export async function knownOptionIds(db: Client, recent?: Recent) {
  const [products, stockOptions, rules, sold] = await Promise.all([
    fetchAll<{ vendor_item_id: string }>((a, b) => db.from("products").select("vendor_item_id").order("vendor_item_id").range(a, b)),
    fetchAllIfExists<{ vendor_item_id: string }>((a, b) => db.from("stock_options").select("vendor_item_id")
      .order("vendor_item_id").range(a, b)),
    fetchAllIfExists<{ vendor_item_id: string }>((a, b) => db.from("option_cost_rules").select("vendor_item_id")
      .order("vendor_item_id").order("effective_from").range(a, b)),
    recent ?? recentSales(db, sinceDays(todayKst(), RECENT_DAYS)),
  ]);
  return [...new Set([...products, ...(stockOptions ?? []), ...(rules ?? []), ...sold.orders].map((r) => r.vendor_item_id)
    .concat(sold.wing.map((o) => o.vendorItemId)))]
    .filter((id) => /^\d{1,30}$/.test(id));
}

/** 판매비용 화면에 필요한 자료. 판매비용 표가 아직 없으면 null. */
export async function loadSellingCosts() {
  const db = await signedInClient();
  const today = todayKst();
  const since = sinceDays(today, RECENT_DAYS);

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
  const recent = await recentSales(db, since);
  const orders = recent.orders;
  const stockOptions = { data: await fetchAllIfExists<{ vendor_item_id: string; channel: string; sku: string }>((a, b) =>
    db.from("stock_options").select("vendor_item_id,channel,sku").order("vendor_item_id").range(a, b)) };
  const basis = await loadCostBasis(db, today);

  const channels = new Map<string, Set<CostChannel>>();
  const addChannel = (id: string, channel: CostChannel) => channels.set(id, (channels.get(id) ?? new Set()).add(channel));
  const lastOrdered = new Map<string, string>();
  for (const order of orders) {
    if (order.source.startsWith("mock") !== (source === "mock")) continue;
    addChannel(order.vendor_item_id, order.source === "api" || order.source === "mock" ? "seller" : "growth");
    const day = order.ordered_at ? kstDay(order.ordered_at) : null;
    if (day && day > (lastOrdered.get(order.vendor_item_id) ?? "")) lastOrdered.set(order.vendor_item_id, day);
  }
  for (const option of stockOptions.data ?? []) addChannel(option.vendor_item_id, option.channel === "growth" ? "growth" : "seller");
  // Wing 판매 파일에만 있는 옵션(주문·상품 목록에 없음)도 카드를 만든다.
  const wing = new Map(recent.wing.map((o) => [o.vendorItemId, o]));
  for (const option of recent.wing) for (const channel of option.channels) addChannel(option.vendorItemId, channel);

  const costRules = rules;
  const names = new Map(products.map((p) => [p.vendor_item_id, p]));
  const ids = new Set([
    ...products.filter((p) => p.last_seen >= since).map((p) => p.vendor_item_id),
    ...recent.wing.map((o) => o.vendorItemId),
    ...costRules.map((r) => r.vendor_item_id),
    ...(stockOptions.data ?? []).map((o) => o.vendor_item_id),
  ]);
  const options: CostOption[] = [...ids].filter((id) => /^\d+$/.test(id)).map((id) => {
    const linked = basis.options.find((o) => o.vendor_item_id === id);
    const code = (linked?.grade ?? (linked ? "new" : null)) as Grade | null;
    // 이름이 반품 재판매인데 등급이 '새상품'(기본값)이거나 재고에 연결하지 않았으면 등급을 모르는 것으로 본다.
    const resale = resaleByName([names.get(id)?.product_name, wing.get(id)?.name]);
    const gradeUnset = resale && (code === null || code === "new");
    return {
      vendorItemId: id,
      name: names.get(id)?.product_name || wing.get(id)?.name || "상품명 자료 없음",
      lastSold: [lastOrdered.get(id), wing.get(id)?.lastSeen].filter((d): d is string => Boolean(d)).sort().at(-1) ?? null,
      channels: [...(channels.get(id) ?? [])].sort(),
      unitCost: unitCostOn(id, today, { ...basis, options: [] }).won,
      stockSku: (stockOptions.data ?? []).find((o) => o.vendor_item_id === id)?.sku ?? null,
      grade: code && !gradeUnset ? GRADE_NAMES[code] ?? null : null,
      gradeUnset,
    };
  });
  return { today, options, rules: costRules, rates, basis, knownIds: await knownOptionIds(db, recent) };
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
