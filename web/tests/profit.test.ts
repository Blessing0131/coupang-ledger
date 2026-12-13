import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import readXlsxFile from "read-excel-file/node";
import type { SalesDay } from "../lib/daily-sales.ts";
import { costSheet, monthSheet, MONTH_SHEET_NAME, PRODUCT_COLUMNS, productSheet, unitemizedNote } from "../lib/export-format.ts";
import { marginContext, type MarginData } from "../lib/margin-context.ts";
import { activeTab, TABS } from "../lib/nav.ts";
import {
  hasMonthData, monthCosts, monthProfit, monthsBetween, orderOnlyDays, pickPeriod, previousMonth, productProfit, productTotals,
  profitDays, recurringActive, recurringConflict, unitemizedSales,
  type ExpenseEntry, type RecurringItem,
} from "../lib/profit.ts";
import { wingSoldOptions, type CostRule } from "../lib/selling-costs.ts";
import { columnName, crc32, writeXlsx } from "../lib/xlsx.ts";

const rule = (id: string, patch: Partial<CostRule> = {}): CostRule => ({
  vendor_item_id: id, effective_from: "2000-01-01", fee_pct: null, logistics_won: null, packing_won: 0, vat_excluded: false, ...patch,
});

// 1: 판매자배송(쿠팡 수수료 10.8%, 택배비 3,000원, 포장비 200원, 직접 입력 원가 7,000원)
// 2·3: 로켓그로스, 같은 재고 상품 BAG(매입 평균 6,500원), 5: 원가 없음 → 마진 계산 대기
const data: MarginData = {
  rules: [
    rule("1", { logistics_won: 3000, packing_won: 200 }),
    rule("2", { fee_pct: 0, logistics_won: 2500, vat_excluded: true }),
    rule("3", { fee_pct: 0, logistics_won: 2000 }),
    rule("5", { fee_pct: 10, logistics_won: 1000 }),
  ],
  rates: [{ vendor_item_id: "1", fee_pct: 10.8, first_seen: "2026-11-01", last_seen: "2026-12-31" }],
  basis: {
    options: [{ vendor_item_id: "2", sku: "BAG", grade: "new" }, { vendor_item_id: "3", sku: "BAG", grade: "poor" }],
    skuCosts: [{ sku: "BAG", effective_from: "2026-11-10", unit_cost_won: 6500, total_quantity: 10, latest_unit_cny: 30,
      latest_fee_per_unit: 0, latest_freight_per_unit: 0 }],
    manualCosts: [{ vendor_item_id: "1", unit_cost: 7000, effective_from: "2000-01-01" }],
    fx: [], weekly: [],
  },
};

const item = (vendorItemId: string, channel: "seller" | "growth", amount: number, quantity: number, productName: string, name = productName + " 옵션") =>
  ({ vendorItemId, channel, amount, quantity, productName, name });
const wingDay = (date: string, items: ReturnType<typeof item>[], ads: number | null): SalesDay => ({
  date, wingSales: items.reduce((s, i) => s + i.amount, 0), wingQuantity: items.reduce((s, i) => s + i.quantity, 0),
  wingItems: items, wingSource: "wing_products", advertisingSpend: ads, advertisingSource: ads === null ? undefined : "ads_growth",
});
const empty = (date: string): SalesDay => ({ date, wingSales: null, advertisingSpend: null });

const days: SalesDay[] = [
  wingDay("2026-12-02", [item("1", "seller", 30000, 2, "보온병"), item("5", "seller", 10000, 1, "거품기")], 5000),
  wingDay("2026-12-03", [item("2", "growth", 14000, 1, "가방")], 3000),
  empty("2026-12-04"), // Wing 파일 없음 → 주문 기준 잠정
];
const orders = { "2026-12-04": { seller: [{ vendorItemId: "1", name: "보온병", channel: "seller" as const, amount: 15000, quantity: 1 }] } };

const expenses: ExpenseEntry[] = [
  { id: 1, expense_date: "2026-12-05", category: "보험료", amount: 100000, memo: "자동차 보험" },
  { id: 2, expense_date: "2026-12-06", category: "외부 광고비", amount: 20000, memo: "네이버" },
  { id: 3, expense_date: "2026-12-07", category: "광고비", amount: 50000, memo: "쿠팡 광고" },
  { id: 4, expense_date: "2026-11-30", category: "기타", amount: 9999, memo: null },
];
const recurring: RecurringItem[] = [
  { id: 1, category: "보험료", name: "자동차  보험", amount: 120000, start_month: "2026-01", end_month: null, day_of_month: 25 },
  { id: 2, category: "대출이자", name: "사업자 대출", amount: 300000, start_month: "2026-11", end_month: null, day_of_month: null },
  { id: 3, category: "보험료", name: "화재보험", amount: 40000, start_month: "2026-01", end_month: "2026-11", day_of_month: null },
];

test("매달 나가는 돈: 기간 안이면 넣고, 같은 항목·이름을 그 달에 직접 넣으면 직접 넣은 금액", () => {
  assert.equal(recurringActive(recurring[2], "2026-11"), true);
  assert.equal(recurringActive(recurring[2], "2026-12"), false);
  assert.equal(recurringActive(recurring[1], "2026-10"), false);
  const costs = monthCosts("2026-12", expenses, recurring, { hasAdData: true });
  const insurance = costs.fixed.find((l) => l.category === "보험료")!;
  assert.equal(insurance.amount, 100000); // 120,000원 매달 항목 대신 직접 넣은 100,000원
  assert.deepEqual(insurance.entries.map((e) => [e.source, e.status, e.replacesRecurring]),
    [["expense", "counted", true], ["recurring", "replaced", false]]);
  assert.equal(costs.fixed.find((l) => l.category === "대출이자")!.amount, 300000);
  assert.equal(costs.fixed.some((l) => l.category === "기타"), false); // 11월 비용은 12월에 안 들어감
  assert.deepEqual(costs.fixed.map((l) => l.category), ["보험료", "대출이자"]);
  assert.equal(costs.externalAds.amount, 20000);
  // 광고센터 광고비가 있는 달: 예전 '광고비'는 빼지 않는다
  assert.equal(costs.legacyAds.amount, 0);
  assert.equal(costs.legacyAds.entries[0].status, "ads_data");
  assert.equal(monthCosts("2026-12", expenses, recurring, { hasAdData: false }).legacyAds.amount, 50000);
  // 다른 항목의 같은 이름은 대신하지 않는다
  const other = monthCosts("2026-12", [{ ...expenses[0], category: "기타" }], recurring, { hasAdData: false });
  assert.equal(other.fixed.find((l) => l.category === "보험료")!.amount, 120000);
});

test("월 손익: 매출 → 수수료·물류비·원가 → 판매 마진(대기 제외) → 광고비 → 고정지출 → 순수익", () => {
  const ctx = marginContext(data);
  const list = profitDays(days, orders, ctx, "2026-12-01", "2026-12-04");
  const p = monthProfit("2026-12", list, expenses, recurring);
  assert.equal(p.revenue, 69000);
  assert.equal(p.knownRevenue, 59000);
  assert.deepEqual(p.pending, { revenue: 10000, options: 1, noItemDays: 0 });
  assert.equal(p.fee, 3564 + 1782);
  assert.equal(p.logistics, 6400 + 2750 + 3200);
  assert.equal(p.cost, 14000 + 6500 + 7000);
  assert.equal(p.salesMargin, 6036 + 4750 + 3018);
  assert.equal(p.salesMargin, p.knownRevenue - p.fee - p.logistics - p.cost);
  assert.equal(p.marginPartial, true);
  assert.equal(p.tentative, true);
  assert.equal(p.tentativeDays, 1);
  assert.equal(p.coupangAds, 8000);
  assert.deepEqual(p.adMissingDays, ["2026-12-04"]);
  assert.equal(p.legacyAds.excluded, true);
  assert.equal(p.fixedTotal, 400000);
  assert.equal(p.netProfit, 13804 - 8000 - 20000 - 400000);
  assert.equal(p.through, "2026-12-04");
  assert.equal(p.salesDays, 3);
});

test("월 손익: 광고센터 광고비가 없는 달은 직접 넣은 쿠팡 광고비를 고정지출로 뺀다", () => {
  const ctx = marginContext(data);
  const noAds = days.map((d) => ({ ...d, advertisingSpend: null, advertisingSource: undefined }));
  const p = monthProfit("2026-12", profitDays(noAds, orders, ctx, "2026-12-01", "2026-12-04"), expenses, recurring);
  assert.equal(p.coupangAds, null);
  assert.equal(p.legacyAds.excluded, false);
  assert.equal(p.fixedTotal, 450000);
  assert.equal(p.netProfit, 13804 - 20000 - 450000);
});

test("월 손익: 마진을 아는 줄이 없으면 판매 마진·순수익은 계산 대기, 매출이 없으면 매출도 없음", () => {
  const ctx = marginContext(data);
  const onlyPending = [wingDay("2026-12-02", [item("5", "seller", 10000, 1, "거품기")], 1000)];
  const p = monthProfit("2026-12", profitDays(onlyPending, {}, ctx, "2026-12-01", "2026-12-31"), [], []);
  assert.equal(p.salesMargin, null);
  assert.equal(p.netProfit, null);
  assert.equal(p.pending.revenue, 10000);
  const none = monthProfit("2026-12", profitDays([empty("2026-12-01")], {}, ctx, "2026-12-01", "2026-12-31"), [], []);
  assert.equal(none.revenue, null);
  assert.equal(none.salesMargin, null);
});

test("월 손익 부가세 제외: 모든 금액 ÷1.1, 판매 마진은 나눈 금액끼리 맞는다", () => {
  const ctx = marginContext(data, "ex");
  const p = monthProfit("2026-12", profitDays(days, orders, ctx, "2026-12-01", "2026-12-04"), expenses, recurring, "ex");
  assert.equal(p.salesMargin, p.knownRevenue - p.fee - p.logistics - p.cost);
  assert.equal(p.fixedTotal, Math.round(100000 / 1.1) + Math.round(300000 / 1.1));
  assert.equal(p.coupangAds, Math.round(5000 / 1.1) + Math.round(3000 / 1.1));
  assert.ok(Math.abs(p.netProfit! - (13804 - 8000 - 20000 - 400000) / 1.1) < 10);
});

test("상품별 손익: 여러 날을 옵션별로 더하고 같은 재고 상품은 묶는다, 적자·저마진 경고", () => {
  const ctx = marginContext(data);
  const more = [...days, wingDay("2026-12-05", [item("3", "growth", 5000, 1, "가방", "가방 반품 하")], null)];
  const list = profitDays(more, orders, ctx, "2026-12-01", "2026-12-05");
  const products = productProfit(list, "revenue");
  assert.deepEqual(products.map((p) => p.name), ["보온병", "가방", "거품기"]);
  const bottle = products[0];
  assert.equal(bottle.options.length, 1);
  assert.deepEqual([bottle.quantity, bottle.revenue, bottle.margin, bottle.tentative], [3, 45000, 6036 + 3018, true]);
  assert.equal(bottle.options[0].fee, 3564 + 1782);
  const bag = products[1];
  assert.equal(bag.sku, "BAG");
  assert.deepEqual(bag.options.map((o) => [o.vendorItemId, o.margin, o.warning]), [["2", 4750, null], ["3", -3500, "loss"]]);
  assert.equal(bag.margin, 1250);
  assert.equal(bag.warning, "low"); // 1,250 ÷ 19,000 = 6.6%
  const whisk = products[2];
  assert.equal(whisk.margin, null);
  assert.equal(whisk.pendingRevenue, 10000);
  assert.deepEqual(whisk.options[0].missing, ["cost"]);
  assert.equal(whisk.options[0].advertising, null); // 단계 5에서 채울 칸
  const totals = productTotals(products);
  assert.equal(totals.revenue, 74000);
  assert.equal(totals.margin, 6036 + 3018 + 1250);
  assert.equal(totals.pendingRevenue, 10000);
  // 마진 낮은 순: 계산 대기는 뒤
  assert.deepEqual(productProfit(list, "margin").map((p) => p.name), ["가방", "보온병", "거품기"]);
});

test("기간 고르기", () => {
  const today = "2026-12-13";
  assert.deepEqual(pickPeriod({}, today), { key: "this-month", from: "2026-12-01", to: today, note: null });
  assert.deepEqual(pickPeriod({ period: "last-month" }, today), { key: "last-month", from: "2026-11-01", to: "2026-11-30", note: null });
  assert.deepEqual(pickPeriod({ period: "7d" }, today), { key: "7d", from: "2026-12-07", to: today, note: null });
  assert.equal(pickPeriod({ period: "30d" }, today).from, "2026-11-14");
  assert.deepEqual(pickPeriod({ period: "custom", from: "2026-12-20", to: "2026-11-02" }, today),
    { key: "custom", from: "2026-11-02", to: today, note: null });
  assert.equal(pickPeriod({ period: "custom", from: "2025-01-01", to: "2026-12-01" }, today).from, "2026-05-30");
  assert.equal(pickPeriod({ period: "custom", from: "2026-02-31", to: "2026-03-01" }, today).key, "this-month");
  assert.equal(previousMonth("2026-01"), "2025-12");
  assert.deepEqual(monthsBetween("2026-11-15", "2027-01-02"), ["2026-11", "2026-12", "2027-01"]);
});

test("엑셀 내려받기: 직접 만든 xlsx를 엑셀 읽기 도구로 다시 읽는다", async () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ["A", "Z", "AA", "ZZ", "AAA"]);
  const ctx = marginContext(data);
  const list = profitDays(days, orders, ctx, "2026-11-01", "2026-12-04");
  const current = monthProfit("2026-12", list, expenses, recurring);
  const products = productProfit(list);
  const file = writeXlsx([monthSheet(current, null), productSheet(products, "12/1~12/4"), costSheet(current),
    { name: "특수<&>\"문자", rows: [["a&b", "<x>", "\u0001제어"], [1.5, -2, null]] }]);
  const sheets = await readXlsxFile(Buffer.from(file));
  assert.deepEqual(sheets.map((s) => s.sheet), [MONTH_SHEET_NAME, "상품별 손익", "비용 내역", "특수<&>\"문자"]);
  const month = sheets[0].data;
  const row = (label: string) => month.find((r) => r[0] === label);
  assert.deepEqual(month[0].slice(0, 3), ["항목", "2026년 12월", "지난달"]);
  assert.equal(row("매출")?.[1], 69000);
  assert.equal(row("판매 마진")?.[1], 13804);
  assert.equal(row("쿠팡 광고비")?.[1], 8000);
  assert.equal(row("고정지출: 보험료")?.[1], 100000);
  assert.equal(row("고정지출: 쿠팡 광고비(직접 입력)")?.[1], 0);
  assert.equal(row("순수익")?.[1], 13804 - 8000 - 20000 - 400000);
  // 영수증 순서
  const order = month.map((r) => r[0]);
  assert.ok(order.indexOf("매출") < order.indexOf("판매수수료") && order.indexOf("매입원가") < order.indexOf("판매 마진")
    && order.indexOf("판매 마진") < order.indexOf("쿠팡 광고비") && order.indexOf("고정지출 합계") < order.indexOf("순수익"));
  const productRows = sheets[1].data;
  assert.deepEqual(productRows[0], PRODUCT_COLUMNS.map((c) => c.header));
  const bottle = productRows.find((r) => r[2] === "1")!;
  assert.equal(bottle[PRODUCT_COLUMNS.findIndex((c) => c.header === "판매 마진")], 9054);
  assert.deepEqual(sheets[3].data, [["a&b", "<x>", "제어"], [1.5, -2, null]]);
  const costs = sheets[2].data;
  assert.ok(costs.some((r) => r[1] === "사업자 대출" && r[3] === 300000 && r[4] === "매달 나가는 돈"));
});

test("하단 메뉴: 다섯 개 이하, 더보기 아래 화면에서는 더보기가 켜진다", () => {
  assert.ok(TABS.length <= 5);
  assert.equal(activeTab("/daily"), "/daily");
  assert.equal(activeTab("/monthly"), "/monthly");
  assert.equal(activeTab("/products"), "/products");
  assert.equal(activeTab("/lab/products"), "/more"); // 정산 기준 상품별 이익은 개발 중 메뉴
  for (const path of ["/more", "/purchases", "/inventory", "/expenses", "/status", "/lab", "/lab/dev"]) assert.equal(activeTab(path), "/more");
  assert.equal(activeTab("/costs"), "/costs");
  assert.equal(activeTab("/login"), null);
});

test("Wing 판매 파일에만 있는 옵션도 판매비용 화면과 붙여넣기에서 찾는다", () => {
  const options = wingSoldOptions([
    { report_date: "2026-12-02", sales_items: [{ vendorItemId: "900", name: "빨강", productName: "우산", channel: "seller" }] },
    { report_date: "2026-12-01", sales_items: [{ vendorItemId: "900", name: "우산, 빨강", channel: "growth" }, { vendorItemId: "x1", name: "잘못된 ID" }] },
    { report_date: "2026-12-03", sales_items: null },
  ]);
  assert.deepEqual(options, [{ vendorItemId: "900", name: "우산, 빨강", lastSeen: "2026-12-02", channels: ["growth", "seller"] }]);
});

test("이 달만 다른 금액은 매달 항목 하나만 대신한다(연결 id, 없으면 같은 이름 하나), 이름을 바꿔도 연결 유지", () => {
  const twins: RecurringItem[] = [
    { id: 1, category: "보험료", name: "자동차 보험", amount: 100000, start_month: "2026-01", end_month: null, day_of_month: null },
    { id: 2, category: "보험료", name: "자동차 보험", amount: 90000, start_month: "2026-01", end_month: null, day_of_month: null },
  ];
  const total = (exp: ExpenseEntry[], items = twins) =>
    monthCosts("2026-12", exp, items, { hasAdData: false }).fixed.find((l) => l.category === "보험료")!.amount;
  const override = (patch: Partial<ExpenseEntry>): ExpenseEntry =>
    ({ id: 10, expense_date: "2026-12-25", category: "보험료", amount: 120000, memo: "자동차 보험", ...patch });
  assert.equal(total([]), 190000);
  assert.equal(total([override({ recurring_id: 2 })]), 100000 + 120000); // 2번 대신
  assert.equal(total([override({ recurring_id: null })]), 120000 + 90000); // 연결 없으면 하나(id 순)만
  const costs = monthCosts("2026-12", [override({ recurring_id: 2 })], twins, { hasAdData: false });
  assert.deepEqual(costs.entries.filter((e) => e.source === "recurring").map((e) => [e.id, e.status]), [[1, "counted"], [2, "replaced"]]);
  // 이름을 바꿔도 연결된 비용이 그 항목을 대신한다(두 번 빠지지 않음)
  const renamed = [{ ...twins[0], name: "차 보험" }];
  assert.equal(total([override({ recurring_id: 1 })], renamed), 120000);
  // 연결된 항목이 그 달에 없으면(끝남) 그냥 비용
  assert.equal(total([override({ recurring_id: 1 })], [{ ...twins[0], end_month: "2026-11" }]), 120000);
});

test("같은 항목·같은 이름의 매달 나가는 돈은 기간이 겹치면 막는다", () => {
  const items: RecurringItem[] = [
    { id: 1, category: "보험료", name: "자동차 보험", amount: 100000, start_month: "2026-01", end_month: "2026-06", day_of_month: null },
  ];
  const base = { category: "보험료", name: " 자동차  보험 ", start_month: "2026-03", end_month: null };
  assert.equal(recurringConflict(items, base)?.id, 1);
  assert.equal(recurringConflict(items, { ...base, start_month: "2026-07" }), null); // 끝난 뒤 다시 시작
  assert.equal(recurringConflict(items, { ...base, category: "대출이자" }), null);
  assert.equal(recurringConflict(items, { ...base, name: "화재보험" }), null);
  assert.equal(recurringConflict(items, { ...base, id: 1 }), null); // 자기 자신 고치기
});

test("광고비 자료 없는 날에서 오늘은 뺀다, 자료가 하나도 없는 달은 비교하지 않는다", () => {
  const ctx = marginContext(data);
  const list = profitDays(days, orders, ctx, "2026-12-01", "2026-12-04");
  assert.deepEqual(monthProfit("2026-12", list, [], [], "in", { today: "2026-12-04" }).adMissingDays, []);
  assert.deepEqual(monthProfit("2026-12", list, [], [], "in", { today: "2026-12-05" }).adMissingDays, ["2026-12-04"]);
  const nothing = monthProfit("2026-11", profitDays(orderOnlyDays("2026-11-01", "2026-11-30"), {}, ctx, "2026-11-01", "2026-11-30"), [], []);
  assert.equal(hasMonthData(nothing), false);
  assert.equal(hasMonthData(monthProfit("2026-11", [], [expenses[3]], [])), true);
  assert.equal(monthSheet(monthProfit("2026-12", list, [], []), null).rows[0][2], "지난달");
});

test("일별 자료 표가 없으면 주문 기준 잠정 날짜로 계산한다", () => {
  const list = orderOnlyDays("2026-11-29", "2026-12-04");
  assert.deepEqual([list[0].date, list.at(-1)!.date, list.length], ["2026-11-29", "2026-12-04", 6]);
  const p = monthProfit("2026-12", profitDays(list, orders, marginContext(data), "2026-12-01", "2026-12-04"), [], []);
  assert.deepEqual([p.revenue, p.tentative, p.salesMargin], [15000, true, 3018]);
});

test("상품별 내역이 없는 날·판매방식 대기 날 매출은 상품별 합계에서 빠지므로 따로 알린다", () => {
  const ctx = marginContext(data);
  const summaryOnly: SalesDay = { date: "2026-12-06", wingSales: 7000, wingQuantity: 2, wingSource: "wing_summary", advertisingSpend: null };
  const list = profitDays([...days, summaryOnly], orders, ctx, "2026-12-01", "2026-12-06");
  const u = unitemizedSales(list);
  assert.deepEqual(u, { revenue: 7000, noItemDays: 1, waitingDays: 1 }); // 12/4 는 로켓그로스 자료 대기
  assert.equal(productTotals(productProfit(list)).revenue + u.revenue, 69000 + 7000);
  assert.match(unitemizedNote(u)!, /상품별 내역이 없는 날 1일의 매출 7,000원/);
  assert.equal(unitemizedNote({ revenue: 0, noItemDays: 0, waitingDays: 0 }), undefined);
  assert.deepEqual(productSheet([], "기간", unitemizedNote(u)).rows.at(-1)?.[0], "확인");
});

test("엑셀: 마진율 차이는 소수 첫째 자리로 반올림", async () => {
  const ctx = marginContext(data);
  const list = profitDays(days, orders, ctx, "2026-12-01", "2026-12-04");
  const now = monthProfit("2026-12", list, [], []);
  const before = { ...now, month: "2026-11", marginRate: 0.337 };
  const sheet = monthSheet({ ...now, marginRate: 0.306 }, before);
  const row = sheet.rows.find((r) => r[0] === "판매 마진율(%)")!;
  assert.deepEqual(row.slice(1, 4), [30.6, 33.7, -3.1]);
  const [read] = await readXlsxFile(Buffer.from(writeXlsx([{ name: "a", rows: [[0.1 + 0.2]] }])));
  assert.deepEqual(read.data, [[0.3]]);
});

test("recurring_expenses.sql: 두 번 실행해도 안전, 겹치는 이름이 이미 있으면 색인 없이 안내, 연결 칸", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  const sql = (file: string) => readFileSync(new URL(`../../supabase/${file}.sql`, import.meta.url), "utf8");
  await db.exec(sql("schema"));
  await db.exec(sql("recurring_expenses"));
  // 예전에 겹치게 넣어 둔 항목이 있는 장부를 흉내: 색인을 지우고 중복을 넣은 뒤 다시 실행
  await db.exec("drop index recurring_expenses_open_name");
  await db.exec(`insert into recurring_expenses (category, name, amount, start_month) values
    ('보험료', '자동차 보험', 100000, '2026-01'), ('보험료', '자동차  보험', 90000, '2026-02')`);
  await db.exec(sql("recurring_expenses")); // 실패하지 않음(안내만)
  const index = async () => (await db.query("select 1 from pg_indexes where indexname = 'recurring_expenses_open_name'")).rows.length;
  assert.equal(await index(), 0);
  await db.exec(`update recurring_expenses set end_month = '2026-06' where amount = 100000`);
  await db.exec(sql("recurring_expenses"));
  assert.equal(await index(), 1);
  await assert.rejects(db.exec(`insert into recurring_expenses (category, name, amount, start_month) values ('보험료', ' 자동차 보험', 1, '2026-08')`));
  // 비용과 매달 항목 연결: 항목을 지우면 연결만 풀린다
  const id = (await db.query<{ id: number }>("select id from recurring_expenses where end_month is null")).rows[0].id;
  await db.exec(`insert into expenses (expense_date, category, amount, memo, recurring_id) values ('2026-12-25', '보험료', 120000, '자동차 보험', ${id})`);
  await db.exec(`delete from recurring_expenses where id = ${id}`);
  assert.deepEqual((await db.query("select recurring_id from expenses")).rows, [{ recurring_id: null }]);
});
