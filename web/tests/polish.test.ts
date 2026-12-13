import assert from "node:assert/strict";
import { test } from "node:test";
import { josa, mondayCalendarWeeks, salesMonthDays, shortAmount, uploadSavedMessage, visibleWeeks } from "../lib/daily-sales.ts";
import { monthSheet } from "../lib/export-format.ts";
import { EXPENSE_CATEGORIES } from "../lib/expense-categories.ts";
import { dayMargin, displayName, resolveItemName } from "../lib/margin.ts";
import { EMPTY_MARGIN_DATA, marginContext, type MarginData } from "../lib/margin-context.ts";
import { checkExpenseInput, monthCosts, monthProfit, realDate, type ExpenseEntry, type RecurringItem } from "../lib/profit.ts";

// ---------- 2. 이번 달 중간: 아직 안 나간 고정지출과 월말 예상 순수익 ----------

const recurring: RecurringItem[] = [
  { id: 1, category: "보험료", name: "자동차 보험", amount: 128000, start_month: "2026-10", end_month: null, day_of_month: 25 },
  { id: 2, category: "대출이자", name: "사업자 대출 이자", amount: 412000, start_month: "2026-10", end_month: null, day_of_month: 10 },
  { id: 3, category: "보험료", name: "창고 보험", amount: 30000, start_month: "2026-10", end_month: null, day_of_month: null },
];
const expenses: ExpenseEntry[] = [
  { id: 1, expense_date: "2026-12-02", category: "외부 광고비", amount: 150000, memo: "네이버" },
  { id: 2, expense_date: "2026-12-20", category: "기타", amount: 33000, memo: "라벨" },
  { id: 3, expense_date: "2026-11-25", category: "보험료", amount: 131500, memo: "자동차 보험" },
];

test("이번 달: 매달 며칠이 지난 항목·날짜가 지난 비용만 빼고, 아직 안 나간 것은 따로(날짜 없는 매달 항목은 나간 것)", () => {
  const costs = monthCosts("2026-12", expenses, recurring, { hasAdData: true, today: "2026-12-13" });
  const status = Object.fromEntries(costs.entries.map((e) => [e.key, e.status]));
  assert.deepEqual(status, { e1: "counted", e2: "upcoming", r1: "upcoming", r2: "counted", r3: "counted" });
  assert.equal(costs.fixed.find((l) => l.category === "보험료")!.amount, 30000);
  assert.equal(costs.fixed.find((l) => l.category === "대출이자")!.amount, 412000);
  assert.deepEqual(costs.upcoming.map((e) => [e.dueDay, e.name]), [[20, "라벨"], [25, "자동차 보험"]]);
  assert.equal(costs.upcomingTotal, 33000 + 128000);
  // 매달 며칠 당일은 나간 것으로 본다
  assert.equal(monthCosts("2026-12", [], recurring, { hasAdData: true, today: "2026-12-25" }).upcoming.length, 0);
});

test("지난달은 그대로 모두 뺀다(아직 안 나간 비용 없음)", () => {
  const costs = monthCosts("2026-11", expenses, recurring, { hasAdData: true, today: "2026-12-13" });
  assert.equal(costs.upcoming.length, 0);
  // 11/25 직접 넣은 자동차 보험이 매달 항목을 대신
  assert.equal(costs.fixed.find((l) => l.category === "보험료")!.amount, 131500 + 30000);
  const r1 = costs.entries.find((e) => e.key === "r1")!;
  assert.deepEqual([r1.status, r1.replacement], ["replaced", { id: 3, amount: 131500, date: "2026-11-25" }]);
});

test("월 손익: 순수익은 오늘까지 나간 것만, 월말 예상 순수익 = 순수익 − 아직 안 나간 고정지출, 엑셀도 같은 줄", () => {
  const p = monthProfit("2026-12", [], expenses, recurring, "in", { today: "2026-12-13" });
  // 판매가 없는 달(매출 0원이 아니라 자료 없음)은 순수익을 모른다 → 예상도 없음
  assert.equal(p.netProfit, null);
  assert.equal(p.forecastNetProfit, null);
  const day = { date: "2026-12-01", revenue: 0, waiting: [], ads: { date: "2026-12-01", total: null, options: [], allocated: 0, unallocated: null,
    status: "none", excess: 0, totalOnly: false } as never,
  margin: { rows: [], revenue: 0, margin: 0, knownRevenue: 0, marginRate: null, pendingCount: 0, pendingRevenue: 0, advertising: null,
    afterAdvertising: null, partial: false, tentative: false, noItems: false } };
  const q = monthProfit("2026-12", [day as never], expenses, recurring, "in", { today: "2026-12-13" });
  assert.equal(q.fixedTotal, 30000 + 412000);
  assert.equal(q.netProfit, 0 - 150000 - 442000);
  assert.equal(q.upcomingTotal, 161000);
  assert.equal(q.forecastNetProfit, q.netProfit! - 161000);
  const sheet = monthSheet(q, null);
  assert.deepEqual(sheet.rows.find((r) => r[0] === "아직 안 나간 고정지출")?.slice(0, 2), ["아직 안 나간 고정지출", 161000]);
  assert.deepEqual(sheet.rows.find((r) => r[0] === "월말 예상 순수익")?.slice(0, 2), ["월말 예상 순수익", q.forecastNetProfit]);
  // 지난달 엑셀에는 예상 줄이 없다
  const past = monthProfit("2026-11", [], expenses, recurring, "in", { today: "2026-12-13" });
  assert.equal(monthSheet(past, null).rows.some((r) => r[0] === "월말 예상 순수익"), false);
});

// ---------- 3. 이 달만 다른 금액 0원, 조사 ----------

test("이 달만 다른 금액 0원 = 그 달은 안 나감(매달 항목 대신 0원)", () => {
  const zero: ExpenseEntry[] = [{ id: 9, expense_date: "2026-12-25", category: "보험료", amount: 0, memo: "자동차 보험", recurring_id: 1 }];
  const costs = monthCosts("2026-12", zero, recurring, { hasAdData: true, today: "2026-12-31" });
  const r1 = costs.entries.find((e) => e.key === "r1")!;
  assert.equal(r1.status, "replaced");
  assert.equal(r1.replacement?.amount, 0);
  assert.equal(costs.fixed.find((l) => l.category === "보험료")!.amount, 30000);
  // 이번 달 중간이어도 0원은 '아직 안 나간 고정지출'에 넣지 않는다
  assert.equal(monthCosts("2026-12", zero, recurring, { hasAdData: true, today: "2026-12-13" }).upcoming.some((e) => e.name === "자동차 보험"), false);
});

test("조사: 받침에 따라 은/는, 이/가, 을/를, 으로/로", () => {
  assert.equal(josa("자동차 보험", "은/는"), "은");
  assert.equal(josa("사업자 대출 이자", "은/는"), "는");
  assert.equal(josa("원가", "이/가"), "가");
  assert.equal(josa("수수료율", "이/가"), "이");
  assert.equal(josa("광고비", "을/를"), "를");
  assert.equal(josa("서울", "으로/로"), "로");
  assert.equal(josa("부산", "으로/로"), "으로");
  assert.equal(josa("2026", "은/는"), "은"); // 육
  assert.equal(josa("보험2", "은/는"), "는"); // 이
  assert.equal(josa("'자동차 보험'", "이/가"), "이");
  assert.equal(josa("ABC", "은/는"), "은(는)");
});

// ---------- 9. 비용 추가 값 확인 ----------

test("비용 추가: 정해진 항목만, 달력에 있는 날짜만, 금액·메모 길이 확인", () => {
  const ok = (patch: Partial<{ date: string; amount: string; category: string; memo: string }>) =>
    checkExpenseInput({ date: "2026-12-05", amount: "50,000원", category: "보험료", memo: "  자동차   보험 ", ...patch }, EXPENSE_CATEGORIES);
  assert.deepEqual(ok({}), { ok: true, value: { date: "2026-12-05", amount: 50000, category: "보험료", memo: "자동차 보험" } });
  assert.equal(ok({ date: "2026-02-31" }).ok, false);
  assert.equal(ok({ date: "2026-13-01" }).ok, false);
  assert.equal(ok({ date: "" }).ok, false);
  assert.equal(ok({ category: "해킹" }).ok, false);
  assert.equal(ok({ category: "" }).ok, false);
  assert.equal(ok({ amount: "0" }).ok, false);
  assert.equal(ok({ amount: "-100" }).ok, false);
  assert.equal(ok({ amount: "99999999999" }).ok, false);
  assert.equal(ok({ memo: "가".repeat(201) }).ok, false);
  const empty = ok({ memo: "" });
  assert.ok(empty.ok && empty.value.memo === null);
  assert.equal(realDate("2028-02-29"), true);
  assert.equal(realDate("2026-02-29"), false);
});

// ---------- 6. 반품 재판매 옵션 이름(8자리 코드) ----------

test("반품 재판매 8자리 코드 이름: 상품 목록 이름 → 재고 상품 이름 → 같은 재고 상품의 새상품 이름 → 코드", () => {
  const names = { product: (id: string) => (id === "A" ? "텀블러 500ml 실버 (반품 재판매 상)" : id === "C" ? "73088210" : null),
    stock: (sku: string) => (sku === "CUP" ? "스테인리스 텀블러" : null) };
  assert.equal(resolveItemName({ vendorItemId: "A", name: "73088210" }, "CUP", names), "텀블러 500ml 실버 (반품 재판매 상)");
  assert.equal(resolveItemName({ vendorItemId: "B", name: "73088211" }, "CUP", names), "스테인리스 텀블러 (반품 재판매)");
  assert.equal(resolveItemName({ vendorItemId: "C", name: "73088212" }, "BAG", names,
    [{ name: "수납 바구니, L", sku: "BAG" }]), "수납 바구니, L (반품 재판매)");
  assert.equal(resolveItemName({ vendorItemId: "D", name: "73088213" }, null, names), "73088213");
  assert.equal(resolveItemName({ vendorItemId: "A", name: "텀블러, 실버" }, null, names), "텀블러, 실버");
});

test("날짜 상세 줄 이름: 코드 대신 상품 이름, 반품 재판매 표시는 그대로", () => {
  const data: MarginData = { ...EMPTY_MARGIN_DATA, basis: { ...EMPTY_MARGIN_DATA.basis,
    options: [{ vendor_item_id: "11", sku: "CUP", grade: "new" }, { vendor_item_id: "12", sku: "CUP", grade: "good" }] },
    names: { products: [], stock: [{ sku: "CUP", name: "스테인리스 텀블러 500ml" }] } };
  const m = dayMargin([{ vendorItemId: "11", name: "스테인리스 텀블러 500ml, 실버", amount: 21900, quantity: 1 },
    { vendorItemId: "12", name: "73088210", amount: 18600, quantity: 1 }], "2026-12-01", marginContext(data));
  assert.equal(m.rows[1].name, "스테인리스 텀블러 500ml (반품 재판매)");
  assert.equal(m.rows[1].resale, true);
  // 이름 자료가 없으면 코드 그대로
  const bare = dayMargin([{ vendorItemId: "12", name: "73088210", amount: 18600, quantity: 1 }], "2026-12-01", marginContext(EMPTY_MARGIN_DATA));
  assert.equal(bare.rows[0].name, "73088210");
});

test("이름 모양 하나로: '상품명, 옵션명' → '상품명 · 옵션명'(숫자 1,000 은 그대로)", () => {
  assert.equal(displayName("무소음 탁상시계, 화이트"), "무소음 탁상시계 · 화이트");
  assert.equal(displayName("무소음 탁상시계,화이트"), "무소음 탁상시계 · 화이트");
  assert.equal(displayName("물병 1,000ml, 블루"), "물병 1,000ml · 블루");
  assert.equal(displayName("수납함, 2개"), "수납함 · 2개");
});

// ---------- 5·10. 달력 짧은 금액, 빈 주, 올리기 결과 문구 ----------

test("휴대폰 달력 칸의 짧은 금액과 오늘 뒤 빈 주 숨기기", () => {
  assert.equal(shortAmount(186100), "18.6만");
  assert.equal(shortAmount(180000), "18만");
  assert.equal(shortAmount(1063200), "106만");
  assert.equal(shortAmount(8464), "8,464");
  assert.equal(shortAmount(-11558), "−1.2만");
  assert.equal(shortAmount(0), "0");
  const weeks = mondayCalendarWeeks("2026-12", salesMonthDays("2026-12", []));
  assert.equal(weeks.length, 5);
  assert.equal(visibleWeeks(weeks, "2026-12-13").length, 2); // 12/1(화)~12/13(일)
  assert.equal(visibleWeeks(weeks, "2027-01-05").length, 5);
});

test("자료 올리기 결과: 며칠치인지와 날짜 범위", () => {
  const label = (d: string) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일`;
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 10, 29 + i)).toISOString().slice(0, 10));
  assert.equal(uploadSavedMessage(days.map((d) => ({ report_date: d, source: "ads_pa" })), label), "14일치(11/29~12/12) 광고비를 저장했어요.");
  assert.equal(uploadSavedMessage([{ report_date: "2026-12-12", source: "wing_products" }], label), "12월 12일 Wing 판매 자료를 저장했어요.");
  assert.match(uploadSavedMessage([{ report_date: "2026-12-12", source: "ads_pa" },
    { report_date: "2026-12-12", source: "ads_products_pa", sales_items: [{}] }], label), /상품별 광고비도/);
});
