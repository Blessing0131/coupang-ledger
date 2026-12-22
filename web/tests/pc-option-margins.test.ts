import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateOptionMargin, type OptionMarginInput } from "../pc/lib/option-margins.ts";

test("쿠팡 옵션 마진은 구성품별 환율에 100을 더하고 결제 수수료와 판매방식별 비용을 적용한다", () => {
  const option: OptionMarginInput = {
    optionId: "100", name: "상품", grade: "새상품", channel: "domestic", price: 20_000,
    growthSellingCost: null, purchases: [],
  };
  const purchase = { date: "2026-10-01", components: [{ unitCny: 20, exchangeRate: 210 }, { unitCny: 5, exchangeRate: 200 }] };
  assert.deepEqual(calculateOptionMargin(option, purchase), { unitCny: 25, cost: 7931, margin: 9869, marginRate: 49.345 });
  assert.equal(calculateOptionMargin({ ...option, channel: "growth", growthSellingCost: 3400 }, purchase).margin, 8669);
  assert.equal(calculateOptionMargin({ ...option, channel: "growth" }, purchase).margin, null);
  assert.equal(calculateOptionMargin(option, undefined).margin, null);
});
