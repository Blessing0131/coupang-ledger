import assert from "node:assert/strict";
import { test } from "node:test";
import { appliedRate, fxUnitCost, unitCostOn, type CostContext, type SkuUnitCost } from "../lib/unit-cost.ts";
import { ALL_PERIODS, bulkRule, parseBulkCosts } from "../lib/bulk-costs.ts";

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

test("원가가 하나도 없으면 0이 아니라 null(원가 입력 필요)", () => {
  assert.deepEqual(unitCostOn("2", "2026-11-01", ctx), { won: null, source: null, sku: "BAG", effectiveFrom: null });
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
