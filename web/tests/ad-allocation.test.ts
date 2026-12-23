import assert from "node:assert/strict";
import { test } from "node:test";
import { adReturn, breakEvenAdReturn, conversionWindowOpen, dayAds, periodAds } from "../lib/ad-allocation.ts";
import { parseDailyReport, roundParts, validReport, type AdProductItem, type AdProductsReport, type RawDailyReport } from "../lib/daily-reports.ts";
import { dailySales, salesMonthDays, type SalesDay } from "../lib/daily-sales.ts";
import { PRODUCT_COLUMNS, productSheet } from "../lib/export-format.ts";
import { marginContext, type MarginData } from "../lib/margin-context.ts";
import { monthProfit, productProfit, productTotals, profitDays } from "../lib/profit.ts";
import type { CostRule } from "../lib/selling-costs.ts";
import { addDays, buildDemoSeed } from "../demo/seed.ts";

const ad = (vendorItemId: string, amount: number, r1: number | null = null, r14: number | null = null, clicks: number | null = 10): AdProductItem =>
  ({ vendorItemId, name: `광고 ${vendorItemId}`, amount, quantity: null, conversionRevenue1d: r1, conversionRevenue14d: r14,
    clicks, impressions: clicks === null ? null : clicks * 100 });

test("하루 나누기: 같은 날 같은 옵션의 PA·NCA는 더하고, 그날 합계 − 상품별 합 = 미배분", () => {
  // PA: 옵션 1 6,000원(전환 1일 20,000·14일 30,000), 옵션 2 2,000원 / NCA: 옵션 1 1,000원(전환매출 칸 없음)
  const d = dayAds("2026-12-02", 10000, [ad("1", 6000, 20000, 30000), ad("2", 2000, 0, 0), ad("1", 1000, null, null, null)]);
  assert.equal(d.status, "split");
  assert.deepEqual(d.options.map((o) => [o.vendorItemId, o.amount]), [["1", 7000], ["2", 2000]]);
  assert.equal(d.allocated, 9000);
  assert.equal(d.unallocated, 1000);
  assert.equal(d.allocated + d.unallocated!, d.total);
  const one = d.options[0];
  // NCA 광고비 1,000원은 전환매출 자료가 없어 광고 수익률 분모에서 뺀다(0원 매출로 치지 않음)
  assert.deepEqual([one.revenue14d, one.spend14d, one.clicks], [30000, 6000, 10]);
  assert.equal(adReturn(one), 5);
  assert.equal(adReturn(one, "1d"), 20000 / 6000);
  assert.equal(adReturn(d.options[1]), 0);
});

test("하루 나누기: 간단 CSV만 있는 날은 전부 미배분, 상품별 합이 넘치면 음수 대신 확인 표시", () => {
  const csv = dayAds("2026-12-03", 12000, []);
  assert.deepEqual([csv.status, csv.allocated, csv.unallocated], ["total_only", 0, 12000]);
  const over = dayAds("2026-12-04", 5000, [ad("1", 4000), ad("2", 2000)]);
  assert.deepEqual([over.status, over.allocated, over.unallocated, over.excess], ["over", 6000, null, 1000]);
  const noTotal = dayAds("2026-12-05", null, [ad("1", 3000)]);
  assert.deepEqual([noTotal.status, noTotal.unallocated, noTotal.allocated], ["no_total", null, 3000]);
  assert.equal(dayAds("2026-12-06", null, []).status, "none");

  const p = periodAds([dayAds("2026-12-02", 10000, [ad("1", 6000, 1, 1), ad("2", 2000)]), csv, over, noTotal]);
  assert.equal(p.total, 10000 + 12000 + 5000);
  assert.equal(p.allocated, 8000 + 6000 + 3000);
  assert.equal(p.unallocated, 2000 + 12000); // 확인 필요한 날은 미배분에 넣지 않음
  assert.deepEqual(p.totalOnlyDays, ["2026-12-03"]);
  assert.deepEqual(p.overDays, [{ date: "2026-12-04", excess: 1000 }]);
  assert.deepEqual(p.noTotalDays, ["2026-12-05"]);
  assert.deepEqual(p.options.map((o) => [o.vendorItemId, o.amount]), [["1", 13000], ["2", 4000]]);
});

test("하루 나누기 부가세 제외: 옵션마다 ÷1.1, 미배분은 (합계÷1.1) − 옵션 합", () => {
  const d = dayAds("2026-12-02", 10000, [ad("1", 3333, 11000, 22000), ad("2", 3333)], "ex");
  assert.equal(d.total, Math.round(10000 / 1.1));
  assert.deepEqual(d.options.map((o) => o.amount), [3030, 3030]);
  assert.equal(d.options.find((o) => o.vendorItemId === "1")!.revenue14d, 20000);
  assert.equal(d.unallocated, Math.round(10000 / 1.1) - 6060);
  // 반올림 때문에 생기는 1원 음수는 0원으로
  const tight = dayAds("2026-12-02", 3, [ad("1", 1), ad("2", 1), ad("3", 1)], "ex");
  assert.equal(tight.status, "split");
  assert.ok(tight.unallocated! >= 0);
});

test("손익분기 광고 수익률 = 1 ÷ 광고 전 마진율, 마진율을 모르거나 0 이하면 없음", () => {
  assert.equal(breakEvenAdReturn(0.25), 4); // 400%
  assert.equal(breakEvenAdReturn(0.2)!.toFixed(4), "5.0000");
  assert.equal(breakEvenAdReturn(0), null);
  assert.equal(breakEvenAdReturn(-0.1), null);
  assert.equal(breakEvenAdReturn(null), null);
});

test("일별 광고센터 금액과 상세 보고서 합계의 차액은 상품에 임의 배분하지 않는다", () => {
  const products = (source: "ads_products_pa" | "ads_products_nca", items: AdProductItem[]): AdProductsReport =>
    ({ report_date: "2026-12-02", source, amount: items.reduce((s, i) => s + i.amount, 0), quantity: null, sales_items: items });
  const rows: (RawDailyReport | AdProductsReport)[] = [
    { report_date: "2026-12-02", source: "ads_pa", amount: 8000, quantity: null },
    { report_date: "2026-12-02", source: "ads_nca", amount: 1000, quantity: null },
    { report_date: "2026-12-02", source: "ads_growth", amount: 99999, quantity: null },
    products("ads_products_pa", [ad("1", 6000), ad("2", 2000)]),
    products("ads_products_nca", [ad("1", 1000)]),
    { report_date: "2026-12-03", source: "ads_growth", amount: 5000, quantity: null },
  ];
  const days = salesMonthDays("2026-12", rows);
  const day2 = days[1];
  assert.equal(dailySales(day2).advertising, 99999);
  assert.equal(day2.adDetailDifference, 90999);
  const fallback=salesMonthDays("2026-12", rows.filter(r=>r.source!=="ads_growth"))[1];
  assert.equal(dailySales(fallback).advertising,9000);
  assert.equal(dayAds(fallback.date,9000,fallback.adItems??[]).unallocated,0);
  assert.equal(day2.adItems?.length, 3);
  const split = dayAds(day2.date, dailySales(day2).advertising, day2.adItems ?? []);
  assert.deepEqual([split.allocated, split.unallocated], [9000, 90999]);
  assert.equal(days[2].adItems, undefined);
  assert.equal(dayAds(days[2].date, dailySales(days[2]).advertising, days[2].adItems ?? []).unallocated, 5000);
});

// ---------- 상품별 손익 + 광고 ----------

const rule = (id: string, patch: Partial<CostRule> = {}): CostRule => ({
  vendor_item_id: id, effective_from: "2000-01-01", fee_pct: 0, logistics_won: 0, packing_won: 0, vat_excluded: false, ...patch,
});
// 옵션 1: 매출 20,000원 원가 15,000원 → 마진 5,000원(25%), 옵션 2: 원가 없음(대기), 옵션 4: 재고 상품 CUP 에 연결된 새 옵션(아직 판매 없음)
const data: MarginData = {
  rules: [rule("1"), rule("2"), rule("3")],
  rates: [],
  basis: {
    options: [{ vendor_item_id: "3", sku: "CUP", grade: "new" }, { vendor_item_id: "4", sku: "CUP", grade: "new" }],
    skuCosts: [{ sku: "CUP", effective_from: "2026-11-01", unit_cost_won: 4000, total_quantity: 10, latest_unit_cny: 20,
      latest_fee_per_unit: 0, latest_freight_per_unit: 0 }],
    manualCosts: [{ vendor_item_id: "1", unit_cost: 15000, effective_from: "2000-01-01" }],
    fx: [], weekly: [],
  },
};
const sale = (vendorItemId: string, amount: number, quantity: number, productName: string) =>
  ({ vendorItemId, channel: "seller" as const, amount, quantity, productName, name: productName + " 옵션" });
const day = (date: string, items: ReturnType<typeof sale>[], ads: number | null, adItems?: AdProductItem[]): SalesDay => ({
  date, wingSales: items.reduce((s, i) => s + i.amount, 0), wingQuantity: items.reduce((s, i) => s + i.quantity, 0),
  wingItems: items, wingSource: "wing_products", advertisingSpend: ads, advertisingSource: ads === null ? undefined : adItems ? "ads_detail" : "ads_growth",
  ...(adItems && { adItems }),
});

const days: SalesDay[] = [
  day("2026-12-02", [sale("1", 20000, 1, "텀블러"), sale("2", 9000, 1, "집게"), sale("3", 10000, 1, "컵")], 10000,
    [ad("1", 4000, 10000, 16000), ad("4", 2500, 0, 0), ad("1", 500, null, null)]),
  day("2026-12-03", [sale("1", 20000, 1, "텀블러")], 7000), // 간단 CSV만: 7,000원 전부 미배분
];

test("상품별 손익: 광고비는 광고집행 옵션에, 판매 없이 광고만 한 옵션도 보이고, 광고 후 마진·손익분기 광고 수익률", () => {
  const ctx = marginContext(data);
  const list = profitDays(days, {}, ctx, "2026-12-01", "2026-12-03");
  const lookup = (id: string) => ({ sku: ctx.unitCost(id, "2026-12-03").sku, grade: ctx.grade?.(id) ?? null });
  const products = productProfit(list, "revenue", { lookup });
  const options = products.flatMap((p) => p.options);
  const tumbler = options.find((o) => o.vendorItemId === "1")!;
  assert.equal(tumbler.margin, 10000);
  assert.equal(tumbler.marginRate, 0.25);
  assert.equal(tumbler.advertising, 4500); // PA 4,000 + NCA 500
  assert.equal(tumbler.adReturn, 16000 / 4000); // 전환매출이 있는 광고비 4,000원 기준 400%
  assert.equal(tumbler.ad.conversionPartial, true);
  assert.equal(tumbler.ad.afterAds, 10000 - 4500);
  assert.equal(tumbler.ad.breakEven, 4); // 1 ÷ 25%
  assert.equal(tumbler.ad.warning, null); // 400% = 손익분기(낮지 않음)
  // 1일 기준 250% < 400% → 광고할수록 손해
  const oneDay = productProfit(list, "revenue", { adWindow: "1d", lookup }).flatMap((p) => p.options).find((o) => o.vendorItemId === "1")!;
  assert.equal(oneDay.adReturn, 2.5);
  assert.equal(oneDay.ad.warning, "below");

  // 광고하지 않은 옵션: 상품별 광고 자료가 있는 기간이라 0원, 원가 없는 옵션의 광고 후 마진은 모름
  const tongs = options.find((o) => o.vendorItemId === "2")!;
  assert.deepEqual([tongs.advertising, tongs.margin, tongs.ad.afterAds, tongs.ad.breakEven], [0, null, null, null]);

  // 판매 없이 광고만 한 옵션 4 는 같은 재고 상품 CUP(옵션 3 컵) 아래로
  const cup = products.find((p) => p.sku === "CUP")!;
  assert.deepEqual(cup.options.map((o) => o.vendorItemId).sort(), ["3", "4"]);
  const adOnly = cup.options.find((o) => o.vendorItemId === "4")!;
  // 판매 없는 광고 옵션: 판매 마진은 모름(null, 대기로 세지 않음), 광고 후 마진 = −광고비
  assert.deepEqual([adOnly.quantity, adOnly.revenue, adOnly.margin, adOnly.advertising, adOnly.ad.afterAds, adOnly.ad.adOnly, adOnly.ad.warning],
    [0, 0, null, 2500, -2500, true, "no_sales"]);
  assert.equal(cup.pendingCount, 0);
  assert.equal(cup.margin, options.find((o) => o.vendorItemId === "3")!.margin); // 광고 옵션은 상품 판매 마진에 0원으로 섞이지 않음
  // 12/3 은 간단 CSV만 있어 옵션 광고 값은 '일부 기간 기준'
  assert.deepEqual([tumbler.ad.partial, tumbler.ad.partialDays, tongs.ad.partial], [true, 1, true]);
  assert.equal(cup.advertising, 2500);
  assert.equal(cup.ad.afterAds, cup.margin! - 2500);
  assert.equal(cup.ad.breakEven, 1 / cup.marginRate!);

  // 기간 합: 상품별 + 미배분 = 쿠팡 광고비
  const ads = periodAds(list.map((d) => d.ads));
  assert.deepEqual([ads.total, ads.allocated, ads.unallocated], [17000, 7000, 3000 + 7000]);
  assert.equal(ads.allocated + ads.unallocated, ads.total);
  assert.deepEqual(ads.totalOnlyDays, ["2026-12-03"]);
});

test("상품별 광고 자료가 없는 기간은 광고비를 모름(null), 광고비는 0원으로 치지 않음", () => {
  const ctx = marginContext(data);
  const csvOnly = [days[1]];
  const products = productProfit(profitDays(csvOnly, {}, ctx, "2026-12-01", "2026-12-03"));
  const o = products[0].options[0];
  assert.deepEqual([o.advertising, o.adReturn, o.ad.afterAds, o.ad.breakEven], [null, null, null, 4]);
});

test("월 손익: 상품별 광고비가 있어도 순수익은 그날 합계로 한 번만 뺀다", () => {
  const ctx = marginContext(data);
  const withItems = monthProfit("2026-12", profitDays(days, {}, ctx, "2026-12-01", "2026-12-31"), [], []);
  const withoutItems = monthProfit("2026-12", profitDays(days.map(({ adItems: _, ...d }) => d), {}, ctx, "2026-12-01", "2026-12-31"), [], []);
  assert.equal(withItems.coupangAds, 17000);
  assert.equal(withItems.netProfit, withoutItems.netProfit);
  assert.equal(withItems.netProfit, withItems.salesMargin! - 17000);
  assert.equal(withItems.adSplit.allocated + withItems.adSplit.unallocated, withItems.coupangAds);
  assert.equal(withoutItems.adSplit.hasOptions, false);

  // 부가세 제외 보기: 상품별·미배분도 ÷1.1 어림값, 순수익 계산은 그대로 그날 합계
  const ex = monthProfit("2026-12", profitDays(days, {}, marginContext(data, "ex"), "2026-12-01", "2026-12-31"), [], [], "ex");
  assert.equal(ex.coupangAds, Math.round(10000 / 1.1) + Math.round(7000 / 1.1));
  assert.ok(Math.abs(ex.adSplit.allocated + ex.adSplit.unallocated - ex.coupangAds!) <= 2);
  assert.equal(ex.netProfit, ex.salesMargin! - ex.coupangAds!);
});

test("엑셀: 광고비·광고 수익률·광고 후 마진·손익분기 광고 수익률 열과 미배분 줄", () => {
  const ctx = marginContext(data);
  const list = profitDays(days, {}, ctx, "2026-12-01", "2026-12-03");
  const sheet = productSheet(productProfit(list), "12/1~12/3", undefined, periodAds(list.map((d) => d.ads)));
  const headers = sheet.rows[0];
  for (const name of ["광고비", "광고 수익률 14일(%)", "광고 수익률 1일(%)", "광고 후 마진", "손익분기 광고 수익률(%)"]) assert.ok(headers.includes(name), name);
  assert.deepEqual(headers, PRODUCT_COLUMNS.map((c) => c.header));
  const col = (name: string) => headers.indexOf(name);
  const tumbler = sheet.rows.find((r) => r[col("옵션ID")] === "1")!;
  assert.deepEqual([tumbler[col("광고비")], tumbler[col("광고 수익률 14일(%)")], tumbler[col("광고 수익률 1일(%)")], tumbler[col("광고 후 마진")],
    tumbler[col("손익분기 광고 수익률(%)")]], [4500, 400, 250, 5500, 400]);
  assert.match(String(sheet.rows.find((r) => r[col("옵션ID")] === "4")![col("확인")]), /판매 없이 광고/);
  assert.deepEqual(sheet.rows.find((r) => r[0] === "상품을 알 수 없는 광고비(합계에 포함)")?.slice(0, 2), ["상품을 알 수 없는 광고비(합계에 포함)", 10000]);
});

test("데모 자료: 상세 광고 보고서 날은 상품별 합 = 그날 광고비, 간단 CSV 날은 전부 미배분", () => {
  const today = "2026-12-13";
  const seed = buildDemoSeed(today, "00000000-0000-4000-8000-000000000001", Date.parse("2026-12-13T09:00:00+09:00"));
  const reports = (seed.tables.find(([t]) => t === "daily_reports")?.[1] ?? []) as unknown as (RawDailyReport | AdProductsReport)[];
  const month = salesMonthDays("2026-12", reports.filter((r) => r.report_date.startsWith("2026-12")));
  const split = month.filter((d) => d.date < today).map((d) => dayAds(d.date, dailySales(d).advertising, d.adItems ?? []));
  for (const d of split.filter((x) => x.status === "split")) assert.equal(d.allocated + d.unallocated!, d.total, d.date);
  assert.ok(split.filter((d) => d.status === "split").every((d) => d.unallocated === 0));
  assert.ok(split.some((d) => d.status === "total_only" && d.date === addDays(today, -3)));
  assert.ok(!split.some((d) => d.status === "over" || d.status === "no_total"));
  // 같은 날 PA·NCA 가 같은 옵션(거치대)에 붙는 날이 있다
  assert.ok(month.some((d) => (d.adItems ?? []).filter((i) => i.vendorItemId === "87412300041").length === 2));
  // 판매 없이 광고만 하는 옵션
  assert.ok(month.some((d) => d.adItems?.some((i) => i.vendorItemId === "87412300013" && i.amount > 0)));
});

test("판 옵션이 모두 마진 계산 대기인 상품에 판매 없는 광고 옵션이 있어도 판매 마진·광고 후 마진은 계산 대기", () => {
  // 옵션 5(원가 없음, 대기)와 같은 상품명의 광고만 한 옵션 6
  const ctx = marginContext({ ...data, rules: [...data.rules, rule("5")] });
  const list = profitDays([day("2026-12-02", [sale("5", 9000, 1, "집게")], 3000, [{ ...ad("6", 3000), name: "집게, 블랙" }])], {}, ctx,
    "2026-12-01", "2026-12-02");
  const products = productProfit(list);
  assert.equal(products.length, 1);
  const tongs = products[0];
  assert.deepEqual(tongs.options.map((o) => o.vendorItemId).sort(), ["5", "6"]);
  assert.deepEqual([tongs.margin, tongs.ad.afterAds, tongs.advertising, tongs.pendingCount], [null, null, 3000, 1]);
  assert.notEqual(tongs.ad.warning, "no_margin");
  assert.equal(productTotals(products).margin, null); // /products '광고비 모두 뺀 마진'도 계산 대기
  const adOnly = tongs.options.find((o) => o.vendorItemId === "6")!;
  assert.deepEqual([adOnly.margin, adOnly.ad.afterAds, adOnly.ad.partial], [null, -3000, false]);
});

test("14일 전환매출이 아직 쌓이는 날(보고서를 광고한 날 + 14일 전에 올림)은 집계 중, 14일 기준 광고 손해 경고에서 뺀다", () => {
  assert.equal(conversionWindowOpen("2026-12-01", "2026-12-14T23:59:00+09:00"), true);
  assert.equal(conversionWindowOpen("2026-12-01", "2026-12-15T00:00:00+09:00"), false);
  assert.equal(conversionWindowOpen("2026-12-01", "2026-12-14T15:00:00Z"), false); // 12/15 00:00 서울
  assert.equal(conversionWindowOpen("2026-12-01", undefined), false); // 올린 시각을 모르면 판단하지 않음
  const ctx = marginContext(data);
  // 텀블러: 마진율 25% → 손익분기 400%. 14일 전환매출 8,000 ÷ 4,000 = 200% < 400%
  const items = [ad("1", 4000, 4000, 8000)];
  const at = (savedAt: string) => ({ ...day("2026-12-02", [sale("1", 20000, 1, "텀블러")], 4000, items), adSavedAt: savedAt });
  const open = productProfit(profitDays([at("2026-12-03T09:00:00+09:00")], {}, ctx, "2026-12-01", "2026-12-02"))[0].options[0];
  assert.deepEqual([open.adReturn, open.ad.conversionOpen, open.ad.warning], [2, true, null]);
  const closed = productProfit(profitDays([at("2026-12-20T09:00:00+09:00")], {}, ctx, "2026-12-01", "2026-12-02"))[0].options[0];
  assert.deepEqual([closed.ad.conversionOpen, closed.ad.warning, closed.ad.partial], [false, "below", false]);
  // 1일 기준은 집계가 끝났으므로 경고한다(100% < 400%)
  const oneDay = productProfit(profitDays([at("2026-12-03T09:00:00+09:00")], {}, ctx, "2026-12-01", "2026-12-02"), "revenue", { adWindow: "1d" })[0].options[0];
  assert.equal(oneDay.ad.warning, "below");
  // 일별 자료 읽기: 상품별 보고서를 올린 시각을 그날 adSavedAt 으로
  const rows: (RawDailyReport | AdProductsReport)[] = [
    { report_date: "2026-12-02", source: "ads_pa", amount: 4000, quantity: null },
    { report_date: "2026-12-02", source: "ads_products_pa", amount: 4000, quantity: null, sales_items: items, saved_at: "2026-12-03T00:10:00+00:00" },
  ];
  assert.equal(salesMonthDays("2026-12", rows)[1].adSavedAt, "2026-12-03T00:10:00+00:00");
});

test("반올림: 옵션별 광고비는 합이 반올림한 합계와 같게 나누고, 예전 자료의 몇 원 차이는 '넘침'으로 보지 않는다", () => {
  assert.deepEqual(roundParts([100.5, 100.5]), [101, 100]);
  assert.deepEqual(roundParts([0.4, 0.4, 0.4]), [1, 0, 0]);
  assert.deepEqual(roundParts([3, 7]), [3, 7]);
  const headers = ["날짜", "캠페인 ID", "광고집행 옵션ID", "광고비"];
  const reports = parseDailyReport([headers, [20261202, 1, "11", "100.5"], [20261202, 1, "12", "100.5"]], "ads_growth", "");
  const total = reports.find((r) => r.source === "ads_pa")!;
  const products = reports.find((r) => r.source === "ads_products_pa") as AdProductsReport;
  assert.equal(total.amount, 201);
  assert.equal(products.amount, 201);
  assert.ok(validReport(products, "2026-12-13"));
  assert.equal(dayAds("2026-12-02", total.amount, products.sales_items).status, "split");
  // 예전 파서로 저장된 자료: 101 + 101 = 202 > 201 → 반올림 차이(옵션 2개 → 1원까지)
  const old = dayAds("2026-12-02", 201, [ad("11", 101), ad("12", 101)]);
  assert.deepEqual([old.status, old.unallocated, old.rounding, old.excess], ["split", 0, 1, 0]);
  assert.equal(dayAds("2026-12-02", 200, [ad("11", 101), ad("12", 101)]).status, "over");
});

test("옵션 열이 없는 상세 보고서를 다시 올리면 그날 옵션별 광고비는 빈 목록으로 바뀐다(예전 줄이 남지 않음)", () => {
  const reports = parseDailyReport([["날짜", "캠페인 ID", "광고비"], [20261202, 1, 5000]], "ads_growth", "");
  const products = reports.find((r) => r.source === "ads_products_pa") as AdProductsReport;
  assert.deepEqual([products.amount, products.sales_items], [0, []]);
  assert.ok(validReport(products, "2026-12-13"));
  // 같은 저장 이름(ads_products_pa)이라 저장할 때 예전 줄을 덮어쓴다 → 그날은 전부 미배분
  const days = salesMonthDays("2026-12", reports);
  const split = dayAds("2026-12-02", dailySales(days[1]).advertising, days[1].adItems ?? []);
  assert.deepEqual([split.status, split.unallocated], ["total_only", 5000]);
  const nca = parseDailyReport([["날짜", "캠페인 ID", "집행 광고비"], [20261202, 1, 700]], "ads_growth", "");
  assert.deepEqual(nca.find((r) => r.source === "ads_products_nca")?.amount, 0);
});
