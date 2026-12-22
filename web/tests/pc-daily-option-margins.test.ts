import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyOptionMargin, mondayCalendarWeeks, monthlyOperatingMargin, monthlyOptionMargin } from "../pc/lib/daily-option-margins.ts";
import type { DailyMargin } from "../pc/lib/ledger-core";
import type { OptionMarginInput } from "../pc/lib/option-margins";

const option: OptionMarginInput = {
  optionId: "77", name: "상품", grade: "새상품", channel: "domestic", price: 20_000, growthSellingCost: null,
  purchases: [
    { date: "2026-10-01", components: [{ unitCny: 20, exchangeRate: 210 }] },
    { date: "2026-11-02", components: [{ unitCny: 20, exchangeRate: 250 }] },
  ],
};
const options = new Map([[option.optionId, option]]);
const base: DailyMargin = {
  date: "2026-11-01", ordered: 4, sold: 99, refunded: 1, settlement: 0, hasSettlements: false,
  cost: null, wingQuantity: 2, wingSales: 40_000, wingSource: "wing_products",
  wingItems: [{ vendorItemId: "77", name: "상품", quantity: 2, amount: 40_000 }],
  advertisingSpend: 3000, advertisingSource: "ads_growth", otherCosts: 0, margin: null, items: [],
};

test("기본 배송비 없이 입력한 월 택배비와 고정비만 한 번 차감한다", () => {
  const refund: DailyMargin = { ...base, date: "2026-11-02", wingQuantity: -1, wingSales: -20_000,
    wingItems: [{ vendorItemId: "77", name: "상품", amount: -20_000, quantity: -1 }], advertisingSpend: 0 };
  const previous = monthlyOptionMargin([base, refund], options, refund.date, undefined);
  const rent = { category: "월세", amount: 1300 };
  const supplies = { category: "자재비", amount: 200 };
  const ads = { category: "광고비", amount: 3000 };
  const operations = monthlyOperatingMargin(previous, [rent, supplies, ads]);
  assert.equal(operations.expenseCents, 150000);
  assert.equal(operations.finalCents, previous.afterAdCents! - 150000);
  assert.equal(operations.hasParcelBill, false);

  const withBill = monthlyOperatingMargin(previous, [rent, { category: "택배비", amount: 4000 }]);
  assert.equal(withBill.hasParcelBill, true);
  assert.equal(withBill.finalCents, previous.afterAdCents! - 530000);
  const manual = new Map<string, OptionMarginInput>([["77", { ...option, fixedUnitMargin: 10_000 }]]);
  assert.equal(dailyOptionMargin(base, manual).parcelCents, 0);
  manual.set("77", { ...option, fixedUnitMargin: 10_000, includedParcelCost: 2700 });
  // 배송 방식이 없는 보관 자료는 판매자배송으로 추정하지 않는다.
  assert.equal(dailyOptionMargin(base, manual).salesCents, 2000000);
  assert.equal(dailyOptionMargin(base, options).parcelCents, 0);
});

test("엑셀 보관 마진이 있어도 추가 택배비를 차감하고 월 손익을 표시한다", () => {
  const summary: DailyMargin = { ...base, wingSource: "wing_summary", wingItems: undefined,
    workbookMarginArchive: { revenue: 40_000, margin: 9000 } };
  const before = monthlyOptionMargin([summary], options, summary.date, undefined);
  const result = monthlyOperatingMargin(before, [{ category: "택배비", amount: 2000 }]);
  assert.deepEqual([result.complete, result.hasParcelBill, result.finalCents], [true, true, 400000]);
});

test("월요일 시작 달력은 월초와 월말이 걸친 주도 해당 달의 날짜만 표시한다", () => {
  const weeks = mondayCalendarWeeks("2026-11", [base]);
  assert.equal(weeks.length, 6);
  assert.deepEqual(weeks[0].slice(0, 6), [null, null, null, null, null, null]);
  assert.equal(weeks[0][6]?.report, base);
  assert.deepEqual(weeks[1].map((cell) => cell?.dayNumber), [2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(weeks[5].map((cell) => cell?.dayNumber ?? null), [30, null, null, null, null, null, null]);
  assert.equal(mondayCalendarWeeks("2026-06", [])[0][0]?.dayNumber, 1);
});

test("Wing 옵션 수량과 판매일의 원가를 써서 일별 광고비를 한 번 뺀다", () => {
  const day = dailyOptionMargin(base, options);
  assert.deepEqual([day.items[0].unitMargin, day.salesCents, day.afterAdCents, day.salesComplete], [11414, 2282800, 1982800, true]);

  const refund = dailyOptionMargin({ ...base, date: "2026-11-02", wingQuantity: -1, wingSales: -20_000,
    wingItems: [{ vendorItemId: "77", name: "상품", amount: -20_000, quantity: -1 }], advertisingSpend: 0 }, options);
  assert.deepEqual([refund.items[0].unitMargin, refund.salesCents, refund.afterAdCents, refund.salesComplete], [10590, -1059000, -1059000, true]);

  assert.equal(dailyOptionMargin({ ...base, date: "2026-09-01" }, options).salesCents, null);
});

test("직접 지정한 개당 마진은 매입 정보가 없어도 판매수량과 월 합계에 반영한다", () => {
  const fixedOptions = new Map([[option.optionId, { ...option, purchases: [], fixedUnitMargin: 10_000 }]]);
  const result = monthlyOptionMargin([base], fixedOptions, base.date, undefined);
  assert.deepEqual([result.daily[0].items[0].unitMargin, result.salesCents, result.afterAdCents, result.complete],
    [10_000, 2_000_000, 1_700_000, true]);
});

test("Wing 일별 합계와 매출·수량이 일치하는 주문에 옵션별 마진을 적용한다", () => {
  const summary: DailyMargin = { ...base, wingSource: "wing_summary", wingItems: undefined,
    reconciledSales: { source: "orders", items: base.wingItems! } };
  const monthly = monthlyOptionMargin([summary], options, base.date, undefined);
  assert.equal(monthly.daily[0].source, "orders");
  assert.deepEqual([monthly.salesCents, monthly.afterAdCents, monthly.complete, monthly.orderDays],
    [2282800, 1982800, true, 1]);
  assert.equal(dailyOptionMargin({ ...summary, wingQuantity: 3 }, options).salesCents, null);
  assert.equal(dailyOptionMargin({ ...summary, wingSales: 39_999 }, options).salesCents, null);
});

test("매출이 같은 엑셀 보관 마진을 사용하고 확인된 옵션이 있으면 옵션을 우선한다", () => {
  const summary: DailyMargin = { ...base, wingSource: "wing_summary", wingItems: undefined,
    workbookMarginArchive: { revenue: 40_000, margin: 9000 } };
  const archive = dailyOptionMargin(summary, options);
  assert.deepEqual([archive.source, archive.salesCents, archive.afterAdCents, archive.salesComplete, archive.items],
    ["workbook", 900000, 600000, true, []]);
  assert.equal(dailyOptionMargin({ ...summary, wingSales: 39_999 }, options).salesCents, null);
  const reconciled = dailyOptionMargin({ ...summary, reconciledSales: { source: "orders", items: base.wingItems! } }, options);
  assert.deepEqual([reconciled.source, reconciled.salesCents], ["orders", 2282800]);
  const direct = dailyOptionMargin({ ...summary, wingSource: "wing_products", wingItems: base.wingItems }, options);
  assert.deepEqual([direct.source, direct.salesCents], [undefined, 2282800]);
});

test("Wing 합계와 맞는 정산 환불은 마진을 차감하고 미등록 옵션이 있으면 대조한 엑셀 마진을 사용한다", () => {
  const returnedItem = { vendorItemId: "77", name: "상품", quantity: -1, amount: -20_000 };
  const refund: DailyMargin = { ...base, wingSource: "wing_summary", wingQuantity: -1, wingSales: -20_000, wingItems: undefined,
    reconciledSales: { source: "settlements", items: [returnedItem] } };
  const result = dailyOptionMargin(refund, options);
  assert.deepEqual([result.source, result.salesCents, result.afterAdCents, result.salesComplete], ["settlements", -1141400, -1441400, true]);
  const unpriced = dailyOptionMargin({ ...refund, workbookMarginArchive: { revenue: -20_000, margin: -5000 } }, new Map());
  assert.deepEqual([unpriced.source, unpriced.reconciledSource, unpriced.salesCents, unpriced.items[0].marginCents],
    ["workbook", "settlements", -500000, null]);
});

test("옵션 원가와 일별 광고비가 빠지면 월 합계의 범위를 구분한다", () => {
  const missingOption = { vendorItemId: "999", name: "미연결", quantity: 1, amount: 10_000 };
  const partial: DailyMargin = { ...base, wingQuantity: 3, wingSales: 50_000, wingItems: [...base.wingItems!, missingOption] };
  const day = dailyOptionMargin(partial, options);
  assert.deepEqual([day.salesCents, day.afterAdCents, day.salesComplete, day.items[1].marginCents], [2282800, 1982800, false, null]);

  const summary: DailyMargin = { ...base, date: "2026-11-02", wingSource: "wing_summary", wingItems: [], advertisingSpend: null, advertisingSource: undefined };
  const monthly = monthlyOptionMargin([partial, summary, { ...base, date: "2026-11-03" }], options, "2026-11-02", 5000);
  assert.deepEqual([monthly.salesCents, monthly.adCents, monthly.afterAdCents, monthly.complete, monthly.elapsedDays, monthly.quantity],
    [2282800, 300000, 1982800, false, 2, 5]);

  const archive = monthlyOptionMargin([{ ...base, advertisingSource: "ads_archive" }, summary], options, "2026-11-02", 5000.2);
  assert.deepEqual([archive.adCents, archive.afterAdCents, archive.usesWorkbook], [500020, 1782780, true]);
  assert.equal(monthlyOptionMargin([summary], options, "2026-11-02", 5000).afterAdCents, null);
  assert.equal(dailyOptionMargin(summary, options).afterAdCents, null);
});
