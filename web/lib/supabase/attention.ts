import { attentionItems, type AttentionInput } from "@/lib/attention";
import { monthEnd, recurringActive } from "@/lib/profit";
import { sellingCostOn, type CostRule, type FeeRate } from "@/lib/selling-costs";
import { appliedRate, unitCostOn } from "@/lib/unit-cost";
import { namhaeAttentionCounts } from "@/lib/namhae-stock";
import type { Balance, Lot, Purchase, StockOption } from "@/lib/stock";
import { loadCostBasis } from "@/lib/supabase/cost-basis";
import { loadNamhaeStock } from "@/lib/supabase/namhae";
import { fetchAll, fetchAllIfExists, missingRelation, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

const SOLD_DAYS = 30;
const REPORT_DAYS = 15;
const RG_SETTLEMENT_DAYS = 45;
/** 이 기간 안에 남해운송 주간 환율을 넣은 적이 있으면 그 방식을 쓰는 사용자로 본다. */
const WEEKLY_RATE_DAYS = 60;

const shift = (day: string, delta: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);
const kstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

/** 사용자가 직접 넣어야 하는데 빠진 항목. 화면 상단 알림에 쓴다. */
export async function loadAttention() {
  const db = await signedInClient();
  const today = todayKst();

  const state = await db.from("app_state").select("key,value").in("key", ["mode", "key_expires_on"]);
  if (state.error) throw state.error;
  const value = (key: string) => state.data?.find((row) => row.key === key)?.value || null;
  const mock = value("mode") === "mock";

  const orders = await fetchAll<{ vendor_item_id: string; product_name: string; ordered_at: string; source: string }>((from, to) =>
    db.from("orders").select("vendor_item_id,product_name,ordered_at,source")
      .in("source", mock ? ["mock", "mock_rocket_growth"] : ["api", "rocket_growth_api"])
      .gte("ordered_at", shift(today, -SOLD_DAYS) + "T00:00:00+09:00").order("order_item_key").range(from, to));
  const sold = new Map<string, string>();
  for (const order of orders) if (!sold.has(order.vendor_item_id) || order.product_name) sold.set(order.vendor_item_id, order.product_name);
  const soldOptions = [...sold].map(([vendorItemId, name]) => ({ vendorItemId, name: name || `옵션 ${vendorItemId}` }));

  const reports = await db.from("daily_reports").select("report_date,source").gte("report_date", shift(today, -REPORT_DAYS));
  if (reports.error && !missingRelation(reports.error)) throw reports.error;

  const rules = await fetchAllIfExists<CostRule>((a, b) => db.from("option_cost_rules")
    .select("vendor_item_id,effective_from,fee_pct,logistics_won,packing_won,vat_excluded")
    .order("vendor_item_id").order("effective_from").range(a, b));
  let missingSellingCost: string[] | null = null;
  if (rules !== null) {
    const rates = await fetchAll<FeeRate>((from, to) => db.from("option_fee_rates")
      .select("vendor_item_id,fee_pct,first_seen,last_seen").eq("source", mock ? "mock" : "api")
      .order("vendor_item_id").order("fee_pct").order("source").range(from, to));
    missingSellingCost = soldOptions.map((o) => o.vendorItemId)
      .filter((id) => sellingCostOn(id, today, rules, rates).missing.length > 0);
  }

  const costs = await fetchAll<{ vendor_item_id: string }>((from, to) =>
    db.from("product_costs").select("vendor_item_id").order("vendor_item_id").range(from, to));
  const stockOptions = await fetchAllIfExists<{ vendor_item_id: string }>((a, b) =>
    db.from("stock_options").select("vendor_item_id").order("vendor_item_id").range(a, b));
  let stock: AttentionInput["stock"] = null;
  let linkedWithCost: string[] | null = null;
  if (stockOptions !== null) {
    const [purchases, rate, recentWeekly] = await Promise.all([
      db.from("purchase_orders").select("id,finalized_at"),
      db.from("weekly_exchange_rates").select("valid_from").lte("valid_from", today).gte("valid_to", today).limit(1),
      db.from("weekly_exchange_rates").select("valid_from").gte("valid_from", shift(today, -WEEKLY_RATE_DAYS)).limit(1),
    ]);
    if (purchases.error) throw purchases.error;
    if (rate.error) throw rate.error;
    if (recentWeekly.error) throw recentWeekly.error;
    const basis = await loadCostBasis(db, shift(today, -1));
    stock = {
      purchases: purchases.data.length,
      linkedOptions: stockOptions.length,
      unfinalizedPurchases: purchases.data.filter((p) => !p.finalized_at).length,
      rateCoversToday: rate.data.length > 0,
      weeklyRateUsed: recentWeekly.data.length > 0,
      appliedRateRecent: basis.installed
        ? appliedRate(today, basis).rate !== null || appliedRate(shift(today, -1), basis).rate !== null : null,
    };
    if (basis.installed) {
      // 재고 상품에 연결만 하고 확정 매입도 직접 입력 원가도 없는 옵션은 '원가 없음'으로 알린다.
      // 원가 확정을 기다리는 매입이 있는 상품은 위 '원가 확정 대기' 알림으로 충분하므로 제외한다.
      const lots = await fetchAll<{ sku: string }>((a, b) => db.from("stock_lots").select("sku")
        .not("purchase_id", "is", null).order("id").range(a, b));
      const purchased = new Set(lots.map((l) => l.sku));
      linkedWithCost = basis.options.filter((o) => purchased.has(o.sku)
        || unitCostOn(o.vendor_item_id, today, basis).won !== null).map((o) => o.vendor_item_id);
    }
  }

  // 로켓그로스 주문이 있으면 정산 리포트를 올렸는지 본다. 표가 없으면 조용히 건너뛴다.
  let rgSettlement: AttentionInput["rgSettlement"] = null;
  if (orders.some((o) => o.source === "rocket_growth_api" || o.source === "mock_rocket_growth")) {
    const rg = await db.from("rg_settlement_lines").select("vendor_item_id")
      .gte("recognized_on", shift(today, -RG_SETTLEMENT_DAYS)).limit(1);
    if (rg.error && !missingRelation(rg.error)) throw rg.error;
    if (!rg.error) rgSettlement = { growthOrders: true, recentLines: (rg.data ?? []).length > 0 };
  }

  // 이번 달 고정지출: 비용 입력과 매달 나가는 돈. 비용 표가 없으면 확인하지 않는다.
  let fixedCosts: AttentionInput["fixedCosts"] = null;
  const month = today.slice(0, 7);
  const expenses = await db.from("expenses").select("id").gte("expense_date", month + "-01").lte("expense_date", monthEnd(month)).limit(1);
  if (expenses.error && !missingRelation(expenses.error)) throw expenses.error;
  if (!expenses.error) {
    const recurring = await fetchAllIfExists<{ start_month: string; end_month: string | null }>((a, b) =>
      db.from("recurring_expenses").select("start_month,end_month").order("id").range(a, b));
    fixedCosts = {
      expenses: (expenses.data ?? []).length,
      recurring: recurring === null ? null : recurring.filter((r) => recurringActive(r, month)).length,
    };
  }

  // 남해운송 주문 → 매입·재고: namhae_stock.sql 을 실행한 장부만.
  let namhae: AttentionInput["namhae"] = null;
  if (stockOptions !== null) {
    const nh = await loadNamhaeStock(db);
    if (nh.installed) {
      const [purchases, lots, balances, options] = await Promise.all([
        fetchAll<Purchase>((a, b) => db.from("purchase_orders").select("*").order("id").range(a, b)),
        fetchAll<Lot>((a, b) => db.from("stock_lots").select("*").order("id").range(a, b)),
        fetchAll<Balance>((a, b) => db.from("stock_balances").select("lot_id,location,quantity").order("lot_id").order("location").range(a, b)),
        fetchAll<Pick<StockOption, "sku" | "channel">>((a, b) => db.from("stock_options").select("sku,channel").order("vendor_item_id").range(a, b)),
      ]);
      namhae = namhaeAttentionCounts({ ...nh, purchases, lots, balances, options });
    }
  }

  return attentionItems({
    today,
    orderDays: [...new Set(orders.map((o) => kstDay(o.ordered_at)))],
    dailyReports: reports.error ? null : reports.data ?? [],
    soldOptions,
    missingSellingCost,
    optionsWithCost: [...costs.map((c) => c.vendor_item_id),
      ...(linkedWithCost ?? (stockOptions ?? []).map((o) => o.vendor_item_id))],
    stock,
    keyExpiresOn: value("key_expires_on"),
    rgSettlement,
    fixedCosts,
    namhae,
  });
}
