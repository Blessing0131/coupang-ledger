/**
 * 장부 계산 (Supabase 모드에서 사용).
 *
 * collector/ledger/report.py 와 export.py 의 계산을 그대로 옮겼다.
 * tests/parity.test.ts 가 같은 원본 데이터로 파이썬 결과와 숫자가 같은지 확인한다.
 * 이 파일은 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

import type { DailyOrderPreviews, OrderChannel, ReportSaleItem } from "./daily-reports";

export type RawOrder = {
  shipment_box_id?: string;
  order_id: string;
  vendor_item_id: string;
  product_name?: string;
  source?: string;
  ordered_at: string;
  quantity: number;
  order_amount: number;
};
export type RawClaim = {
  shipment_quantities?: string | null;
  source?: string;
  created_at?: string;
  receipt_id: string;
  order_id: string;
  vendor_item_id: string;
  claim_status: string;
  quantity: number;
};
export type RawSale = {
  sale_key?: string;
  sale_type?: string;
  order_id?: string;
  source?: string;
  sale_date?: string | null;
  sale_amount?: number;
  service_fee?: number;
  vendor_item_id: string;
  product_name: string;
  recognition_date: string;
  quantity: number;
  settlement_amount: number;
};
export type RawPayout = {
  settlement_date: string;
  status: string;
  recognition_from: string;
  recognition_to: string;
  final_amount: number;
};
export type RawCost = { vendor_item_id: string; unit_cost: number; effective_from: string };
export type RawSaleCost = { sale_key: string; quantity: number; cost_amount: number };
export type RawExpense = { category?: string; expense_date: string; amount: number };
export type RawRun = {
  started_at: string;
  finished_at: string | null;
  status: string;
  mode: string;
  error: string | null;
  counts_json?: { sections?: import("./data").SyncRun["sections"]; replay?: boolean;
    upload?: import("./data").SyncRun["upload"]; rocket_growth_orders?: number; rocket_growth_failed?: number } | null;
};
export type RawLedger = {
  orders: RawOrder[];
  claims: RawClaim[];
  sales: RawSale[];
  payouts: RawPayout[];
  product_costs: RawCost[];
  inventory_sale_costs?: RawSaleCost[];
  expenses: RawExpense[];
  sync_runs: RawRun[];
};
export type LedgerMeta = { today: string; mode: "mock" | "live"; keyExpiresOn: string | null };

export const COMPLETED_CLAIMS = new Set(["CANCEL_COMPLETED", "RETURNS_COMPLETED", "CANCEL", "RETURNS_COMPLETE"]);
const MONTHS_TO_SHOW = 4;
const KEY_WARN_DAYS = 14;

/** 날짜·시각 문자열을 한국 날짜(YYYY-MM-DD)로. Supabase는 UTC로 돌려주므로 꼭 바꿔야 한다. */
export function kstDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const ms = Date.parse(value.includes("T") || value.includes(" ") ? value : `${value}T00:00:00+09:00`);
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
}

export function monthsBack(today: string, count = MONTHS_TO_SHOW): string[] {
  let [y, m] = today.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function costIndex(costs: RawCost[]) {
  const byItem = new Map<string, { from: string; cost: number }[]>();
  for (const c of costs) {
    const list = byItem.get(c.vendor_item_id) ?? [];
    list.push({ from: kstDate(c.effective_from), cost: Number(c.unit_cost) });
    byItem.set(c.vendor_item_id, list);
  }
  for (const list of byItem.values()) list.sort((a, b) => b.from.localeCompare(a.from));
  return (vendorItemId: string, day: string): number | null => {
    const hit = byItem.get(vendorItemId)?.find((c) => c.from <= day);
    return hit ? hit.cost : null;
  };
}

function pyRound1(x: number): number {
  return Math.round(x * 10) / 10;
}

export function dailyOrderPreviews(orders: RawOrder[], mode: LedgerMeta["mode"] = "live"): DailyOrderPreviews {
  const days = new Map<string, Partial<Record<OrderChannel, Map<string, ReportSaleItem>>>>();
  for (const order of orders) {
    if (Boolean(order.source?.startsWith("mock")) !== (mode === "mock")) continue;
    const channel = order.source === "rocket_growth_api" || order.source === "mock_rocket_growth" ? "growth"
      : order.source === "api" || order.source === "mock" ? "seller" : null;
    if (!channel) continue;
    const date = kstDate(order.ordered_at);
    const byChannel = days.get(date) ?? {};
    const items = byChannel[channel] ?? new Map<string, ReportSaleItem>();
    const item = items.get(order.vendor_item_id) ?? { vendorItemId: order.vendor_item_id, name: "", channel, amount: 0, quantity: 0 };
    item.quantity += Number(order.quantity);
    item.amount += Number(order.order_amount);
    if (order.product_name && order.product_name > item.name) item.name = order.product_name;
    items.set(order.vendor_item_id, item);
    byChannel[channel] = items;
    days.set(date, byChannel);
  }
  return Object.fromEntries([...days].map(([date, channels]) => [date, Object.fromEntries(
    Object.entries(channels).map(([channel, items]) => [channel, [...items.values()]]),
  )]));
}

/** 완료 수량을 주문·옵션·출처별로 한 번만 배분한다. 배송별 가격이 다르면 잠정이다. */
export function netOrders(raw: Pick<RawLedger,"orders"|"claims">) {
  const key = (r: RawOrder | RawClaim) => [r.source ?? "api", r.order_id, r.vendor_item_id].join("|");
  type ClaimGroup = { left: number; boxes: Map<string, number>; receipts: Set<string> };
  const claims = new Map<string, ClaimGroup>();
  for (const c of raw.claims) {
    if (!COMPLETED_CLAIMS.has(c.claim_status)) continue;
    const group = claims.get(key(c)) ?? { left: 0, boxes:new Map<string,number>(), receipts: new Set<string>() };
    const boxes:Record<string,number> = c.shipment_quantities ? JSON.parse(c.shipment_quantities) : {"":c.quantity};
    for (const [box,count] of Object.entries(boxes)) {
      if (box) group.boxes.set(box,(group.boxes.get(box) ?? 0)+Math.max(0,count));
      else group.left += Math.max(0,count);
    }
    group.receipts.add(c.receipt_id);
    claims.set(key(c), group);
  }
  const groups = new Map<string, { order: RawOrder; day: string; qty: number; amt: number; exact: number; allocated: number; prices: Set<number> }>();
  for (const o of raw.orders) {
    const day = kstDate(o.ordered_at);
    const id = key(o) + "|" + day;
    const group = groups.get(id) ?? { order:o, day, qty:0, amt:0, exact:0, allocated:0, prices:new Set<number>() };
    group.amt += Number(o.order_amount);
    group.qty += Number(o.quantity);
    const boxes = claims.get(key(o))?.boxes;
    const count = boxes?.get(o.shipment_box_id ?? "") ?? 0;
    if (o.quantity>0) {
      const take = Math.min(count,o.quantity);
      if (take) boxes!.set(o.shipment_box_id!,count-take);
      group.allocated += take;
      group.exact += Math.round(o.order_amount*take/o.quantity);
      if (take<o.quantity) group.prices.add(o.order_amount/o.quantity);
    }
    groups.set(id, group);
  }
  const orders = [...groups.values()].sort((a,b)=>a.day.localeCompare(b.day)).map(({order,day,qty,amt,prices,exact,allocated})=>{
    const claim = claims.get(key(order));
    const remaining = Math.max(0,qty-allocated);
    const unknown = Math.min(claim?.left ?? 0, remaining);
    if (claim) claim.left -= unknown;
    const take = allocated+unknown;
    const deduction = exact+(unknown ? Math.round((amt-exact)*unknown/remaining) : 0);
    return {...order, day, qty, amt, deduction, take, net:amt-deduction,
      receipts:take ? [...claim!.receipts] : [], estimate:unknown>0 && unknown<remaining && prices.size>1};
  });
  for (const c of claims.values()) for (const count of c.boxes.values()) c.left += count;
  return {orders, unmatched:[...claims].filter(([,c])=>c.left>0)};
}

export function costedSales(raw: RawLedger) {
  const costOn = costIndex(raw.product_costs);
  const tracked = new Map((raw.inventory_sale_costs ?? []).map((r) => [r.sale_key, r]));
  const originals = new Map<string, {qty:number; cost:number|null}[]>();
  const returned = new Map<string,number>();
  return [...raw.sales].sort((a,b)=>a.recognition_date.localeCompare(b.recognition_date)
    || Number(a.quantity<0)-Number(b.quantity<0)
    || (a.sale_key===b.sale_key ? 0 : (a.sale_key ?? "") < (b.sale_key ?? "") ? -1 : 1)).map((s) => {
    const day = kstDate(s.recognition_date);
    const qty = Number(s.quantity);
    const key = [s.source, s.order_id, s.vendor_item_id].join("|");
    const link = s.sale_key ? tracked.get(s.sale_key) : undefined;
    const linked = link && qty !== 0 && Number(link.quantity) === qty;
    let unitCost = costOn(s.vendor_item_id, day);
    let cost = linked ? Number(link.cost_amount) : unitCost === null ? null : unitCost * qty;
    if (linked) unitCost = Math.round(Number(link.cost_amount)/qty);
    if (qty < 0 || s.sale_type === "REFUND") {
      const before = returned.get(key) ?? 0;
      const after = before - qty;
      returned.set(key, after);
      if (!linked) {
        const candidates = originals.get(key) ?? [];
        const sale = candidates[0];
        if (!s.order_id || qty >= 0 || candidates.length !== 1 || sale.cost === null || after > sale.qty) {
          cost = unitCost = null;
        } else {
          cost = Math.round(sale.cost * before / sale.qty) - Math.round(sale.cost * after / sale.qty);
          unitCost = Math.round(sale.cost / sale.qty);
        }
      }
    } else if (qty > 0) {
      originals.set(key, [...(originals.get(key) ?? []), {qty,cost}]);
    }
    return {...s,day,qty,cost,unitCost};
  });
}

export function buildSnapshot(raw: RawLedger, meta: LedgerMeta) {
  const months = monthsBack(meta.today);
  const {orders} = netOrders(raw);
  const sales = costedSales(raw);
  const claimed = orders.filter(o=>o.take).map(o=>({day:o.day,amount:o.deduction,receipts:o.receipts}));

  const summaries: Record<string, unknown> = {};
  const products: Record<string, unknown> = {};
  const daily: Record<string, unknown> = {};

  for (const month of months) {
    const inMonth = (day: string) => day.startsWith(month);
    const mOrders = orders.filter((o) => inMonth(o.day));
    const mClaims = claimed.filter((c) => inMonth(c.day));
    const mSales = sales.filter((s) => inMonth(s.day));

    let settlement = 0;
    let profit = 0;
    const missing = new Map<string, string>();
    for (const s of mSales) {
      const settle = Number(s.settlement_amount);
      settlement += settle;
      if (s.vendor_item_id === "DELIVERY") {
        profit += settle;
        continue;
      }
      if (s.cost === null) {
        missing.set(s.vendor_item_id, s.product_name);
        continue;
      }
      profit += settle - s.cost;
    }
    const expenses = raw.expenses
      .filter((e) => inMonth(kstDate(e.expense_date)))
      .reduce((sum, e) => sum + Number(e.amount), 0);
    const orderGross = mOrders.reduce((sum, o) => sum + o.amt, 0);
    const orderClaimed = Math.round(mClaims.reduce((sum, c) => sum + c.amount, 0));

    summaries[month] = {
      orderNet: orderGross - orderClaimed,
      orderGross,
      orderClaimed,
      orderCount: new Set(mOrders.map((o) => o.order_id)).size,
      claimCount: new Set(mClaims.flatMap((c) => c.receipts)).size,
      settlement,
      profit,
      expenses,
      profitAfterExpenses: profit - expenses,
      missingCost: [...missing.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([vendorItemId, name]) => ({ vendorItemId, name })),
    };

    // 상품별
    const byItem = new Map<string, { name: string; rows: typeof sales }>();
    for (const s of mSales) {
      if (s.vendor_item_id === "DELIVERY") continue;
      const item = byItem.get(s.vendor_item_id) ?? { name: s.product_name, rows: [] };
      if (s.product_name > item.name) item.name = s.product_name;
      item.rows.push(s);
      byItem.set(s.vendor_item_id, item);
    }
    const rows = [...byItem.entries()].map(([vendorItemId, item]) => {
      let quantity = 0;
      let settle = 0;
      let cost = 0;
      let missingCost = false;
      let unitCost: number | null = null;
      for (const sale of item.rows.sort((a, b) => a.day.localeCompare(b.day) || (a.sale_key ?? "").localeCompare(b.sale_key ?? ""))) {
        quantity += sale.qty;
        settle += Number(sale.settlement_amount);
        if (sale.cost === null) missingCost = true;
        else {
          unitCost = sale.unitCost;
          cost += sale.cost;
        }
      }
      const rowProfit = missingCost ? null : settle - cost;
      return {
        vendorItemId,
        name: item.name,
        quantity,
        settlement: settle,
        cost,
        profit: rowProfit,
        missingCost,
        unitCost,
        margin: rowProfit !== null && settle ? pyRound1((rowProfit / settle) * 100) : null,
      };
    });
    rows.sort((a, b) => Number(!a.missingCost) - Number(!b.missingCost) || b.settlement - a.settlement);
    products[month] = rows;

    // 하루별
    const [y, m] = month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const days = Array.from({ length: lastDay }, (_, i) => ({
      date: `${month}-${String(i + 1).padStart(2, "0")}`,
      orders: 0,
      settlement: 0,
    }));
    const dayMap = new Map(days.map((d) => [d.date, d]));
    for (const o of mOrders) dayMap.get(o.day)!.orders += o.amt;
    const claimByDay = new Map<string, number>();
    for (const c of mClaims) claimByDay.set(c.day, (claimByDay.get(c.day) ?? 0) + c.amount);
    for (const [day, amt] of claimByDay) dayMap.get(day)!.orders -= Math.round(amt);
    for (const s of mSales) dayMap.get(s.day)!.settlement += Number(s.settlement_amount);
    daily[month] = days;
  }

  // 지급: 날짜·상태별로 묶어 최근 12개
  const payoutGroups = new Map<string, { date: string; status: string; amount: number; from: string; to: string }>();
  for (const p of raw.payouts) {
    const date = kstDate(p.settlement_date);
    const key = `${date}|${p.status}`;
    const g = payoutGroups.get(key) ?? { date, status: p.status, amount: 0, from: kstDate(p.recognition_from), to: kstDate(p.recognition_to) };
    g.amount += Number(p.final_amount);
    if (kstDate(p.recognition_from) < g.from) g.from = kstDate(p.recognition_from);
    if (kstDate(p.recognition_to) > g.to) g.to = kstDate(p.recognition_to);
    payoutGroups.set(key, g);
  }
  const payouts = [...payoutGroups.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);

  const history = raw.sync_runs.filter(r=>r.mode===meta.mode);
  const runs = [...history]
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
    .slice(0, 10)
    .map((r) => ({ startedAt: r.started_at, finishedAt: r.finished_at, status: r.counts_json?.rocket_growth_failed && r.status==="success" ? "partial" : r.status,
      upload:r.counts_json?.upload, replay:r.counts_json?.replay, sections:r.counts_json?.sections, mode: r.mode, error: r.error,
      rocketGrowth: r.counts_json?.rocket_growth_failed ? "failed" as const
        : typeof r.counts_json?.rocket_growth_orders === "number" ? "success" as const : undefined }));
  const lastSuccess = history
    .filter((r) => r.status === "success" && r.finished_at && !r.counts_json?.replay &&
      !r.counts_json?.rocket_growth_failed && (!r.counts_json?.upload || r.counts_json.upload==="success"))
    .sort((a, b) => Date.parse(b.finished_at!) - Date.parse(a.finished_at!))[0];

  const warnings: string[] = [];
  if (meta.keyExpiresOn) {
    const left = daysBetween(meta.today, meta.keyExpiresOn);
    if (left < 0) warnings.push(`쿠팡 API 키가 ${meta.keyExpiresOn}에 만료됐습니다. WING에서 재발급하세요.`);
    else if (left <= KEY_WARN_DAYS)
      warnings.push(`쿠팡 API 키가 ${left}일 뒤(${meta.keyExpiresOn}) 만료됩니다. WING에서 재발급하세요.`);
  }
  if (runs[0]?.upload==="failed") warnings.push("웹 업로드 실패 · 이전 자료가 보일 수 있어요.");
  if (runs[0]?.status==="partial") warnings.push("일부 수집 실패 · 수집 상태를 확인하세요.");
  if (runs[0] && (runs[0].status === "failed" || runs[0].status === "interrupted")) {
    warnings.push(`최근 수집이 실패했습니다: ${runs[0].error ?? runs[0].status}`);
  }

  return {
    generatedAt: new Date().toISOString(),
    today: meta.today,
    mode: meta.mode,
    lastSync: lastSuccess?.finished_at ?? null,
    keyExpiresOn: meta.keyExpiresOn,
    warnings,
    months,
    summaries,
    daily,
    orderPreviews: dailyOrderPreviews(raw.orders, meta.mode),
    products,
    payouts,
    runs,
  };
}
