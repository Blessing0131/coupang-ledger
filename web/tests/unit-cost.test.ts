import assert from "node:assert/strict";
import { test } from "node:test";
import { appliedRate, fxUnitCost, unitCostOn, type CostContext, type SkuUnitCost } from "../lib/unit-cost.ts";
import { ALL_PERIODS, bulkCostRows, bulkRule, bulkRuleRows, laterRecordCount, parseBulkCosts } from "../lib/bulk-costs.ts";
import { ruleOn } from "../lib/selling-costs.ts";

const avg = (from: string, won: number, patch: Partial<SkuUnitCost> = {}): SkuUnitCost => ({
  sku: "BAG", effective_from: from, unit_cost_won: won, total_quantity: 10,
  latest_unit_cny: 30, latest_fee_per_unit: 90, latest_freight_per_unit: 400, ...patch,
});

const ctx: CostContext = {
  // 새상품 옵션 1과 반품 재판매 등급 옵션 2(최상), 3(하)이 같은 재고 상품 BAG 을 쓴다. 4는 연결 안 됨.
  options: [
    { vendor_item_id: "1", sku: "BAG", grade: "new" },
    { vendor_item_id: "2", sku: "BAG", grade: "best" },
    { vendor_item_id: "3", sku: "BAG", grade: "poor" },
  ],
  skuCosts: [avg("2026-11-10", 6500), avg("2026-12-01", 6800, { latest_unit_cny: 32 })],
  manualCosts: [
    { vendor_item_id: "1", unit_cost: 7000, effective_from: "2000-01-01" },
    { vendor_item_id: "4", unit_cost: 3000, effective_from: "2026-11-01" },
  ],
  fx: [],
  weekly: [],
};

test("첫 확정 매입 전에는 직접 입력 원가, 확정한 날부터는 매입 평균", () => {
  assert.deepEqual(unitCostOn("1", "2026-11-09", ctx), { won: 7000, source: "manual", sku: "BAG", effectiveFrom: "2000-01-01" });
  assert.deepEqual(unitCostOn("1", "2026-11-10", ctx), { won: 6500, source: "stock_avg", sku: "BAG", effectiveFrom: "2026-11-10" });
  assert.equal(unitCostOn("1", "2026-12-01", ctx).won, 6800);
  assert.deepEqual(unitCostOn("4", "2026-12-01", ctx), { won: 3000, source: "manual", sku: null, effectiveFrom: "2026-11-01" });
});

test("첫 원가 확정 전 판매는 직접 입력 원가가 없으면 첫 확정 매입 원가를 소급해 쓴다", () => {
  // 옵션 2(등급 최상)는 직접 입력 원가가 없고, BAG 첫 확정은 11/10(6,500원)
  assert.deepEqual(unitCostOn("2", "2026-11-01", ctx), { won: 6500, source: "stock_first", sku: "BAG", effectiveFrom: "2026-11-10" });
  // 직접 입력 원가가 그날 적용되면 그것이 먼저
  assert.deepEqual(unitCostOn("1", "2026-11-01", ctx).source, "manual");
  // 확정 매입이 아예 없는 SKU는 null(매입 원가 확정 전)
  const none = { ...ctx, options: [{ vendor_item_id: "7", sku: "NEW" }] };
  assert.deepEqual(unitCostOn("7", "2026-12-01", none), { won: null, source: null, sku: "NEW", effectiveFrom: null });
});

test("원가가 하나도 없으면 0이 아니라 null(원가 입력 필요)", () => {
  assert.deepEqual(unitCostOn("4", "2026-10-31", ctx), { won: null, source: null, sku: null, effectiveFrom: null });
  assert.equal(unitCostOn("999", "2026-12-01", ctx).won, null);
});

test("같은 재고 상품을 쓰는 등급 옵션은 같은 매입 평균 원가를 쓴다", () => {
  const costs = ["1", "2", "3"].map((id) => unitCostOn(id, "2026-12-05", ctx));
  assert.deepEqual(costs.map((c) => [c.won, c.source]), [[6800, "stock_avg"], [6800, "stock_avg"], [6800, "stock_avg"]]);
});

test("적용 환율 우선순위: 직접 입력 > 남해운송 주간 > 시장 환율", () => {
  const rates = {
    fx: [
      { day: "2026-12-08", source: "market" as const, krw_per_cny: 195.5 },
      { day: "2026-12-09", source: "market" as const, krw_per_cny: 196 },
      { day: "2026-12-09", source: "manual" as const, krw_per_cny: 199 },
      { day: "2026-12-10", source: "market" as const, krw_per_cny: 197 },
    ],
    weekly: [{ valid_from: "2026-12-10", valid_to: "2026-12-16", krw_per_cny: 201, source: "남해운송" }],
  };
  assert.deepEqual(appliedRate("2026-12-08", rates), { rate: 195.5, source: "market", rateDay: "2026-12-08" });
  assert.deepEqual(appliedRate("2026-12-09", rates), { rate: 199, source: "manual", rateDay: "2026-12-09" });
  assert.deepEqual(appliedRate("2026-12-10", rates), { rate: 201, source: "weekly", rateDay: "2026-12-10" });
  assert.deepEqual(appliedRate("2026-12-11", { ...rates, fx: [...rates.fx, { day: "2026-12-11", source: "manual", krw_per_cny: 190 }] }),
    { rate: 190, source: "manual", rateDay: "2026-12-11" });
});

test("주말·공휴일은 가장 가까운 이전 시장 환율, 7일 넘게 없으면 환율 없음", () => {
  const rates = { fx: [{ day: "2026-12-11", source: "market" as const, krw_per_cny: 196.2 }], weekly: [] };
  assert.deepEqual(appliedRate("2026-12-13", rates), { rate: 196.2, source: "market", rateDay: "2026-12-11" });
  assert.equal(appliedRate("2026-12-17", rates).rate, 196.2);
  assert.deepEqual(appliedRate("2026-12-18", rates), { rate: null, source: null, rateDay: null });
  assert.equal(appliedRate("2026-12-10", rates).rate, null);
});

test("오늘 환율 기준 원가 = 최근 매입 위안 단가 × 그날 환율 + 개당 수수료 + 개당 운임·기타", () => {
  const withFx = { ...ctx, fx: [{ day: "2026-12-12", source: "market" as const, krw_per_cny: 200 }] };
  const today = fxUnitCost("BAG", "2026-12-13", withFx);
  assert.equal(today.won, 32 * 200 + 90 + 400);
  assert.deepEqual([today.rate, today.rateSource, today.rateDay, today.cny], [200, "market", "2026-12-12", 32]);
  assert.equal(fxUnitCost("BAG", "2026-12-13", ctx).won, null, "환율이 없으면 계산하지 않음");
  assert.equal(fxUnitCost("BAG", "2026-11-01", withFx).won, null, "확정 매입 전");
});

test("붙여넣기: 제목 줄 건너뛰기, 찾음·모르는 옵션·값 오류, 빈칸 허용", () => {
  const text = [
    "옵션ID\t수수료율(%)\t개당 물류비\t개당 포장비\t개당 원가",
    "111\t10.8\t2,600\t300\t7,200원",
    "222\t\t3100\t\t",
    "333\t10.8\t2600\t\t",
    "444\t120\t\t\t",
    "abc\t1\t\t\t",
    "111\t9\t\t\t",
    "555\t\t\t\t",
    "",
  ].join("\r\n");
  const { rows, skippedHeader } = parseBulkCosts(text, ["111", "222", "444", "555"]);
  assert.equal(skippedHeader, true);
  assert.deepEqual(rows.map((r) => [r.line, r.vendorItemId, r.status]), [
    [2, "111", "found"], [3, "222", "found"], [4, "333", "unknown"], [5, "444", "invalid"],
    [6, "abc", "invalid"], [7, "111", "invalid"], [8, "555", "invalid"],
  ]);
  assert.deepEqual([rows[0].feePct, rows[0].logisticsWon, rows[0].packingWon, rows[0].unitCost], [10.8, 2600, 300, 7200]);
  assert.deepEqual([rows[1].feePct, rows[1].logisticsWon, rows[1].packingWon, rows[1].unitCost], [null, 3100, null, null]);
  assert.match(rows[5].problem!, /같은 옵션/);
});

test("붙여넣기: 빈칸은 그날 적용 중인 값을 이어 쓰고, 다시 붙여도 같은 줄이 된다", () => {
  const existing = [{ vendor_item_id: "222", effective_from: ALL_PERIODS, fee_pct: 0, logistics_won: 2000, packing_won: 200,
    vat_excluded: false, memo: "처음 입력" }];
  const [row] = parseBulkCosts("222\t\t3100\t\t", ["222"]).rows;
  const first = bulkRule(row, existing, "2026-12-01", true)!;
  assert.deepEqual(first, { vendor_item_id: "222", effective_from: "2026-12-01", fee_pct: 0, logistics_won: 3100,
    packing_won: 200, vat_excluded: true, memo: "붙여넣기 일괄 입력" });
  const again = bulkRule(row, [...existing, first], "2026-12-01", true);
  assert.deepEqual(again, first);
  const onlyCost = parseBulkCosts("222\t\t\t\t5000", ["222"]).rows[0];
  assert.equal(bulkRule(onlyCost, existing, ALL_PERIODS, true), null, "원가만 있으면 판매비용 규칙은 건드리지 않음");
  const feeOnly = bulkRule(parseBulkCosts("222\t7.5", ["222"]).rows[0], existing, ALL_PERIODS, true)!;
  assert.deepEqual([feeOnly.fee_pct, feeOnly.logistics_won, feeOnly.vat_excluded, feeOnly.memo], [7.5, 2000, false, "처음 입력"]);
});

test("붙여넣기 '모든 기간': 이후 날짜 규칙에도 넣은 칸이 들어가 오늘 값이 바뀌고, 빈칸은 오늘 값을 지킨다", () => {
  // 리뷰에서 재현한 경우: 6/1부터 물류비 2600(수수료 8%, 포장 300)인 옵션에 물류비 3,000원만 '모든 기간'으로 붙임
  const rules = [{ vendor_item_id: "111", effective_from: "2026-06-01", fee_pct: 8, logistics_won: 2600, packing_won: 300,
    vat_excluded: true, memo: "6월 인상" }];
  const [row] = parseBulkCosts("111\t\t3,000원", ["111"]).rows;
  const saved = bulkRuleRows(row, rules, ALL_PERIODS, false, "2026-12-13");
  assert.deepEqual(saved.map((r) => [r.effective_from, r.fee_pct, r.logistics_won, r.packing_won, r.vat_excluded, r.memo]), [
    [ALL_PERIODS, 8, 3000, 300, false, "붙여넣기 일괄 입력"],
    ["2026-06-01", 8, 3000, 300, false, "6월 인상"],
  ]);
  const after = [...saved];
  const today = ruleOn(after.map((r) => ({ ...r })), "111", "2026-12-13")!;
  assert.deepEqual([today.fee_pct, today.logistics_won, today.packing_won], [8, 3000, 300]);
  assert.equal(laterRecordCount(row, rules, [], ALL_PERIODS, "2026-12-13", false), 1);
  assert.equal(laterRecordCount(row, after, [], ALL_PERIODS, "2026-12-13", false), 0, "다시 붙이면 바뀔 이후 기록 없음");
  assert.deepEqual(bulkRuleRows(row, after, ALL_PERIODS, false, "2026-12-13").slice(1), [], "다시 붙여도 같은 줄");
  // 날짜를 고르면 그 날짜 줄 하나만, 빈칸은 그 날짜에 적용 중인 값
  const dated = bulkRuleRows(row, rules, "2026-12-01", false, "2026-12-13");
  assert.deepEqual(dated.map((r) => [r.effective_from, r.fee_pct, r.logistics_won, r.packing_won]), [["2026-12-01", 8, 3000, 300]]);
  assert.equal(laterRecordCount(row, rules, [], "2026-12-01", "2026-12-13"), 0);
});

test("붙여넣기 '모든 기간' 원가: 이후에 넣어 둔 원가도 같은 값으로 바꾼다", () => {
  const costs = [{ vendor_item_id: "111", unit_cost: 7000, effective_from: ALL_PERIODS },
    { vendor_item_id: "111", unit_cost: 7500, effective_from: "2026-09-01" },
    { vendor_item_id: "222", unit_cost: 1000, effective_from: "2026-09-01" }];
  const [row] = parseBulkCosts("111\t\t\t\t7,200", ["111"]).rows;
  assert.deepEqual(bulkCostRows(row, costs, ALL_PERIODS), [
    { vendor_item_id: "111", unit_cost: 7200, effective_from: ALL_PERIODS },
    { vendor_item_id: "111", unit_cost: 7200, effective_from: "2026-09-01" },
  ]);
  assert.deepEqual(bulkCostRows(row, costs, "2026-12-01"), [{ vendor_item_id: "111", unit_cost: 7200, effective_from: "2026-12-01" }]);
  assert.equal(laterRecordCount(row, [], costs, ALL_PERIODS, "2026-12-13"), 1);
  assert.equal(bulkRule(row, [], ALL_PERIODS, true), null);
});

test("붙여넣기: 0.11 처럼 비율로 적은 수수료율은 값 오류", () => {
  const rows = parseBulkCosts("111\t0.11\n222\t0\t2600\n333\t.5", ["111", "222", "333"]).rows;
  assert.deepEqual(rows.map((r) => r.status), ["invalid", "found", "invalid"]);
  assert.match(rows[0].problem!, /수수료율은 % 숫자로 적어요 \(예: 10\.8\)/);
  assert.equal(rows[1].feePct, 0);
});
