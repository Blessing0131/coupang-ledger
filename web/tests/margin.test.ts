import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyOrderPreviews } from "../lib/ledger-core.ts";
import { dailySales, type SalesDay } from "../lib/daily-sales.ts";
import { dayMargin, groupByProduct, itemMargin, marginPeriod, salesMargin, vatAmount, vatView } from "../lib/margin.ts";
import { EMPTY_MARGIN_DATA, marginContext, type MarginData } from "../lib/margin-context.ts";
import { sellingCostOn, sellingCostWon, type CostRule } from "../lib/selling-costs.ts";

const rule = (id: string, patch: Partial<CostRule> = {}): CostRule => ({
  vendor_item_id: id, effective_from: "2000-01-01", fee_pct: null, logistics_won: null, packing_won: 0, vat_excluded: false, ...patch,
});

// 1: 판매자배송(쿠팡 수수료 10.8%, 택배비 3,000원, 포장비 200원, 직접 입력 원가 7,000원)
// 2·3: 로켓그로스 반품 재판매 등급 옵션(최상·하)이 재고 상품 BAG 의 매입 평균 원가를 같이 쓴다
// 4: 수수료율만 있음(물류비 없음) → 대기, 5: 판매비용은 있는데 원가 없음 → 대기
const data: MarginData = {
  rules: [
    rule("1", { logistics_won: 3000, packing_won: 200 }),
    rule("2", { fee_pct: 0, logistics_won: 2500, vat_excluded: true }),
    rule("3", { fee_pct: 0, logistics_won: 2000 }),
    rule("5", { fee_pct: 10, logistics_won: 1000 }),
    rule("1", { effective_from: "2026-12-10", logistics_won: 3500, packing_won: 200 }),
  ],
  rates: [
    { vendor_item_id: "1", fee_pct: 10.8, first_seen: "2026-11-01", last_seen: "2026-12-31" },
    { vendor_item_id: "4", fee_pct: 10.8, first_seen: "2026-11-01", last_seen: "2026-12-31" },
  ],
  basis: {
    options: [{ vendor_item_id: "2", sku: "BAG", grade: "best" }, { vendor_item_id: "3", sku: "BAG", grade: "poor" },
      { vendor_item_id: "6", sku: "CUP", grade: "new" }],
    skuCosts: [
      { sku: "BAG", effective_from: "2026-11-10", unit_cost_won: 6500, total_quantity: 10, latest_unit_cny: 30, latest_fee_per_unit: 0, latest_freight_per_unit: 0 },
      { sku: "CUP", effective_from: "2026-11-10", unit_cost_won: 6543.5, total_quantity: 10, latest_unit_cny: 30, latest_fee_per_unit: 0, latest_freight_per_unit: 0 },
    ],
    manualCosts: [{ vendor_item_id: "1", unit_cost: 7000, effective_from: "2000-01-01" },
      { vendor_item_id: "4", unit_cost: 1000, effective_from: "2000-01-01" }],
    fx: [], weekly: [],
  },
};
data.rules.push(rule("6", { fee_pct: 0, logistics_won: 0 }));
const ctx = marginContext(data);
const day = "2026-12-02";

test("매출 − 수수료(×1.1) − 물류비 − 포장비 − 원가 = 마진", () => {
  const m = itemMargin({ vendorItemId: "1", amount: 30000, quantity: 2 }, day, ctx);
  assert.deepEqual({ ...m, breakdown: undefined }, {
    revenue: 30000, fee: 3564, logistics: 6000, packing: 400, unitCost: 7000, cost: 14000,
    margin: 6036, marginRate: 6036 / 30000, missing: [], costWaiting: null, costSource: "manual", feeSource: "coupang", breakdown: undefined,
  });
  assert.equal(m.breakdown.feePct, 10.8);
  assert.equal(m.breakdown.logisticsPerUnit, 3000);
  assert.equal(m.breakdown.quantity, 2);
  // 판매비용 금액은 selling-costs.ts 와 같은 식
  const won = sellingCostWon(30000, 2, sellingCostOn("1", day, data.rules, data.rates));
  assert.deepEqual([m.fee, m.logistics, m.packing], [won.fee, won.logistics, won.packing]);
  // 적용 시작일이 지나면 새 물류비
  assert.equal(itemMargin({ vendorItemId: "1", amount: 30000, quantity: 2 }, "2026-12-10", ctx).logistics, 7000);
});

test("모르는 비용은 0원으로 계산하지 않고 마진 계산 대기", () => {
  const four = itemMargin({ vendorItemId: "4", amount: 10000, quantity: 1 }, day, ctx);
  assert.deepEqual(four.missing, ["logistics"]);
  assert.equal(four.margin, null);
  assert.equal(four.marginRate, null);
  const five = itemMargin({ vendorItemId: "5", amount: 10000, quantity: 1 }, day, ctx);
  assert.deepEqual(five.missing, ["cost"]);
  assert.equal(five.fee, 1100);
  const unknown = itemMargin({ vendorItemId: "9", amount: 10000, quantity: 1 }, day, ctx);
  assert.deepEqual(unknown.missing, ["fee", "logistics", "cost"]);
  // 표가 없으면(빈 자료) 모두 대기
  assert.deepEqual(itemMargin({ vendorItemId: "1", amount: 30000, quantity: 2 }, day, marginContext(EMPTY_MARGIN_DATA)).missing,
    ["fee", "logistics", "cost"]);
  // 판 것이 없는 줄은 0원
  const none = itemMargin({ vendorItemId: "9", amount: 0, quantity: 0 }, day, ctx);
  assert.deepEqual([none.margin, none.missing, none.marginRate], [0, [], null]);
});

test("반품 재판매 등급 옵션은 같은 재고 상품의 매입 평균 원가와 자기 판매비용을 쓴다", () => {
  const best = itemMargin({ vendorItemId: "2", amount: 9000, quantity: 1 }, day, ctx);
  const poor = itemMargin({ vendorItemId: "3", amount: 7000, quantity: 1 }, day, ctx);
  assert.deepEqual([best.cost, best.costSource, best.breakdown.sku], [6500, "stock_avg", "BAG"]);
  assert.equal(best.logistics, 2750); // 부가세 별도 물류비 ×1.1
  assert.equal(best.margin, -250); // 적자
  assert.equal(poor.margin, 7000 - 2000 - 6500);
  // 첫 원가 확정 전 판매는 첫 확정 매입 원가를 소급(직접 입력 원가가 없을 때)
  const early = itemMargin({ vendorItemId: "2", amount: 9000, quantity: 1 }, "2026-11-09", ctx);
  assert.deepEqual([early.cost, early.costSource, early.missing, early.costWaiting], [6500, "stock_first", [], null]);
  // 연결된 재고 상품에 확정 매입이 아예 없으면 '매입 원가 확정 전'(매입 화면으로), 연결 안 된 옵션은 '원가 입력 필요'
  const linkedNoPurchase = marginContext({ ...data, basis: { ...data.basis, options: [...data.basis.options, { vendor_item_id: "5", sku: "NEW" }] } });
  assert.equal(itemMargin({ vendorItemId: "5", amount: 10000, quantity: 1 }, day, linkedNoPurchase).costWaiting, "purchase");
  assert.equal(itemMargin({ vendorItemId: "5", amount: 10000, quantity: 1 }, day, ctx).costWaiting, "input");
});

test("원가 × 수량은 원 단위 반올림, 반품(음수 수량)은 되돌려 받은 것으로 계산", () => {
  const cup = itemMargin({ vendorItemId: "6", amount: 30000, quantity: 3 }, day, ctx);
  assert.equal(cup.cost, 19631); // 6,543.5 × 3 = 19,630.5
  assert.equal(cup.margin, 30000 - 19631);
  const refund = itemMargin({ vendorItemId: "1", amount: -15000, quantity: -1 }, day, ctx);
  assert.deepEqual([refund.fee, refund.logistics, refund.packing, refund.cost], [-1782, -3000, -200, -7000]);
  assert.equal(refund.margin, -15000 + 1782 + 3000 + 200 + 7000);
  assert.equal(refund.marginRate, null);
});

test("부가세 제외 보기는 모든 금액을 1.1로 나누고 마진은 나눈 금액끼리 다시 뺀다", () => {
  assert.equal(vatView("ex"), "ex");
  assert.equal(vatView(undefined), "in");
  assert.equal(vatAmount(11000, "ex"), 10000);
  assert.equal(vatAmount(11000), 11000);
  const ex = itemMargin({ vendorItemId: "1", amount: 30000, quantity: 2 }, day, marginContext(data, "ex"));
  assert.deepEqual([ex.revenue, ex.fee, ex.logistics, ex.packing, ex.cost], [27273, 3240, 5455, 364, 12727]);
  assert.equal(ex.margin, 27273 - 3240 - 5455 - 364 - 12727);
  assert.ok(Math.abs(ex.margin! - 6036 / 1.1) <= 2);
  assert.equal(ex.breakdown.vat, "ex");
  assert.ok(Math.abs(ex.breakdown.unitCost! - 7000 / 1.1) < 1e-9);
});

test("하루 합계는 아는 줄만 더하고 대기 줄 수를 센다", () => {
  const items = [
    { vendorItemId: "1", name: "파랑", productName: "컵", amount: 30000, quantity: 2 },
    { vendorItemId: "2", name: "73074131", productName: "가방", amount: 9000, quantity: 1 },
    { vendorItemId: "3", name: "73074132", productName: "가방 하", amount: 7000, quantity: 1 },
    { vendorItemId: "4", name: "빨강", productName: "컵", amount: 10000, quantity: 1 },
  ];
  const result = dayMargin(items, day, ctx);
  assert.equal(result.margin, 6036 - 250 - 1500);
  assert.equal(result.pendingCount, 1);
  assert.equal(result.pendingRevenue, 10000);
  assert.equal(result.knownRevenue, 46000);
  assert.deepEqual(result.rows.map((r) => [r.grade, r.resale]), [[null, false], ["best", true], ["poor", true], [null, false]]);
  assert.equal(dayMargin([items[3]], day, ctx).margin, null);
  assert.equal(dayMargin([], day, ctx).margin, 0);

  // 같은 SKU 등급 옵션은 한 상품, 나머지는 상품명으로 묶는다
  const groups = groupByProduct(result.rows, "margin");
  assert.deepEqual(groups.map((g) => [g.key, g.rows.map((r) => r.vendorItemId), g.margin, g.pendingCount]), [
    ["sku:BAG", ["3", "2"], -1750, 0],
    ["name:컵", ["1", "4"], 6036, 1],
  ]);
  assert.deepEqual(groupByProduct(result.rows, "revenue").map((g) => g.key), ["name:컵", "sku:BAG"]);
  assert.deepEqual(groupByProduct(result.rows).map((g) => [g.partial, g.marginRate]), [[false, -1750 / 16000], [true, 6036 / 30000]]);

  // 주문 기준 줄(상품명이 name 에 있음): 묶음 이름은 반품 재판매가 아닌 새상품 옵션, 등급 옵션은 이름이 숫자가 아니어도 반품 재판매
  const orderRows = dayMargin([
    { vendorItemId: "2", name: "가방 반품 최상", amount: 9000, quantity: 1 },
    { vendorItemId: "201", name: "가방", amount: 5000, quantity: 1 },
  ], day, marginContext({ ...data, basis: { ...data.basis, options: [...data.basis.options, { vendor_item_id: "201", sku: "BAG", grade: "new" }] } })).rows;
  assert.deepEqual(orderRows.map((r) => r.resale), [true, false]);
  assert.equal(groupByProduct(orderRows)[0].name, "가방");
});

test("일별 매출 자료에 마진을 붙인다: 잠정 주문, 대기 판매방식, 광고비 뺀 마진", () => {
  const date = "2026-12-08";
  const ordered_at = "2026-12-07T15:03:00Z";
  const orders = dailyOrderPreviews([
    { order_id: "1", vendor_item_id: "1", product_name: "컵", source: "api", ordered_at, quantity: 2, order_amount: 30000 },
    { order_id: "2", vendor_item_id: "4", product_name: "컵", source: "api", ordered_at, quantity: 1, order_amount: 10000 },
  ]);
  const salesDay: SalesDay = { date, wingSales: null, advertisingSpend: 5000 };
  const sales = dailySales(salesDay, orders[date]);
  assert.equal(sales.tentative, true);
  const m = salesMargin(sales, date, ctx);
  assert.equal(m.margin, itemMargin({ vendorItemId: "1", amount: 30000, quantity: 2 }, date, ctx).margin);
  assert.equal(m.afterAdvertising, m.margin! - 5000);
  assert.equal(m.tentative, true);
  assert.equal(m.partial, true); // 4번 옵션 대기 + 로켓그로스 자료 대기
  assert.deepEqual(sales.waiting, ["growth"]);
  assert.deepEqual(m.rows.map((r) => r.origin), ["order", "order"]);

  const exAds = salesMargin(sales, date, marginContext(data, "ex"));
  assert.equal(exAds.advertising, 4545);

  // 요약 파일만 있는 날은 상품 내역이 없어 마진을 모른다
  const summary = salesMargin(dailySales({ date, wingSales: 50000, advertisingSpend: null, wingSource: "wing_summary" }), date, ctx);
  assert.deepEqual([summary.margin, summary.noItems, summary.afterAdvertising], [null, true, null]);
  // 매출 자료가 없는 날
  assert.equal(salesMargin(dailySales({ date, wingSales: null, advertisingSpend: 1000 }), date, ctx).margin, null);

  // Wing 상품별 파일(확정)
  const wing = dailySales({ date, wingSales: 39000, advertisingSpend: 1000, wingSource: "wing_products",
    wingItems: [{ vendorItemId: "1", name: "파랑", channel: "seller", amount: 30000, quantity: 2 },
      { vendorItemId: "2", name: "73074131", channel: "growth", amount: 9000, quantity: 1 }] });
  const confirmed = salesMargin(wing, date, ctx);
  assert.deepEqual([confirmed.margin, confirmed.partial, confirmed.tentative, confirmed.afterAdvertising], [6036 - 250, false, false, 6036 - 250 - 1000]);

  const period = marginPeriod([confirmed, m, summary].map((d) => ({ ...d, hasSales: true })));
  assert.deepEqual([period.pendingDays, period.noAdsDays], [1, 0]);
  const noAds = marginPeriod([{ ...confirmed, advertising: null, afterAdvertising: null, hasSales: true }, { ...confirmed, hasSales: true }]);
  assert.deepEqual([noAds.pendingDays, noAds.noAdsDays, noAds.afterAdvertising.partial], [0, 1, true]);
  assert.deepEqual(period.margin, { amount: 5786 + m.margin!, partial: true, tentative: true });
  assert.deepEqual(period.afterAdvertising.amount, 4786 + m.afterAdvertising!);
});
