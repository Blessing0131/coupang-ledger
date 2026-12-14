import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionItems, todayNeeds, type AttentionInput } from "../lib/attention.ts";

const base: AttentionInput = {
  today: "2026-12-13",
  orderDays: [],
  dailyReports: [],
  soldOptions: [],
  missingSellingCost: [],
  optionsWithCost: [],
  stock: { unfinalizedPurchases: 0, purchases: 0, rateCoversToday: true },
  keyExpiresOn: null,
};
// 11/29 ~ 12/12 (오늘 12/13 전 14일)
const everyDay = (source: string) => Array.from({ length: 14 }, (_, i) => ({
  report_date: new Date(Date.UTC(2026, 10, 29 + i)).toISOString().slice(0, 10), source,
}));
const keys = (input: Partial<AttentionInput>) => attentionItems({ ...base, ...input }).map((i) => i.key);

test("모두 들어 있으면 알림이 없다", () => {
  assert.deepEqual(keys({ dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")] }), []);
});

test("주문이 있었는데 Wing 파일이 없는 날과 광고비 없는 날을 알린다(오늘은 제외)", () => {
  const items = attentionItems({ ...base, orderDays: ["2026-12-10", "2026-12-12", "2026-12-13"],
    dailyReports: [{ report_date: "2026-12-10", source: "wing_seller" }, ...everyDay("ads_growth").filter((r) => r.report_date !== "2026-12-11")] });
  const wing = items.find((i) => i.key === "wing-file");
  assert.equal(wing?.title, "Wing 판매 파일이 없는 날 1일");
  assert.match(wing!.detail, /^12\/12\./);
  assert.equal(items.find((i) => i.key === "ads-file")?.title, "광고비 자료가 없는 날 1일");
});

test("판매비용·원가 없는 옵션을 이름과 함께 알린다", () => {
  const items = attentionItems({ ...base, dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")],
    soldOptions: [{ vendorItemId: "1", name: "거품기" }, { vendorItemId: "2", name: "계량스푼" }, { vendorItemId: "3", name: "깔때기" }],
    missingSellingCost: ["1", "3"], optionsWithCost: ["2"] });
  assert.equal(items.find((i) => i.key === "selling-cost")?.detail.startsWith("거품기, 깔때기."), true);
  assert.equal(items.find((i) => i.key === "unit-cost")?.title, "원가가 없는 옵션 2개");
  // 누르면 첫 번째 빠진 옵션 카드로 바로 간다.
  assert.equal(items.find((i) => i.key === "selling-cost")?.href, "/costs#option-1");
  assert.equal(items.find((i) => i.key === "unit-cost")?.href, "/costs#option-1");
});

test("설치 안 된 표와 키 만료는 맨 앞(긴급)에 둔다", () => {
  const items = attentionItems({ ...base, dailyReports: null, missingSellingCost: null, keyExpiresOn: "2026-12-20",
    stock: { unfinalizedPurchases: 2, purchases: 3, rateCoversToday: false, weeklyRateUsed: true } });
  assert.deepEqual(items.map((i) => [i.key, i.level]), [
    ["api-key", "urgent"], ["setup-daily", "urgent"], ["setup-costs", "urgent"], ["purchase", "warn"], ["weekly-rate", "warn"],
  ]);
  assert.equal(items[0].title, "쿠팡 API 키가 7일 뒤 만료돼요");
});

test("매입이 하나도 없으면 주간 환율은 묻지 않는다", () => {
  assert.equal(keys({ dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")],
    stock: { unfinalizedPurchases: 0, purchases: 0, rateCoversToday: false } }).includes("weekly-rate"), false);
});

test("매입이 있는데 오늘·어제 적용 환율이 없으면 '오늘 적용 환율이 없어요' 하나만 알린다", () => {
  const filled = { dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")] };
  const items = attentionItems({ ...base, ...filled,
    stock: { unfinalizedPurchases: 0, purchases: 2, rateCoversToday: false, appliedRateRecent: false } });
  assert.deepEqual(items.map((i) => i.key), ["fx-daily"]);
  assert.equal(items[0].title, "오늘 적용 환율이 없어요");
  assert.equal(items[0].href, "/purchases#fx-daily");
  // 시장 환율이 들어오면 사라진다. 남해운송 주간 환율을 쓰지 않는 사용자에게는 주간 환율 알림도 띄우지 않는다.
  assert.deepEqual(keys({ ...filled, stock: { unfinalizedPurchases: 0, purchases: 2, rateCoversToday: false, appliedRateRecent: true } }),
    []);
  // 최근 60일 안에 주간 환율을 넣은 사용자에게만 '남해운송 주간 환율' 알림이 남는다(같은 환율 칸으로 연결).
  const weekly = attentionItems({ ...base, ...filled,
    stock: { unfinalizedPurchases: 0, purchases: 2, rateCoversToday: false, appliedRateRecent: true, weeklyRateUsed: true } });
  assert.deepEqual(weekly.map((i) => i.key), ["weekly-rate"]);
  assert.equal(weekly[0].title, "이번 주 남해운송 주간 환율(재매입 예상 원가용)이 없어요");
  assert.equal(weekly[0].href, "/purchases#fx-daily");
  // 매입이 없으면 묻지 않는다.
  assert.deepEqual(keys({ ...filled, stock: { unfinalizedPurchases: 0, purchases: 0, rateCoversToday: false, appliedRateRecent: false } }), []);
});

test("cost_basis.sql 실행 전이면 설치 안내를 긴급으로 보여 준다", () => {
  const items = attentionItems({ ...base, dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")],
    stock: { unfinalizedPurchases: 0, purchases: 1, rateCoversToday: true, appliedRateRecent: null } });
  assert.deepEqual(items.map((i) => [i.key, i.level]), [["setup-cost-basis", "urgent"]]);
});

test("매입이 없어도 재고에 옵션을 연결했으면 cost_basis.sql 설치를 안내한다", () => {
  const filled = { dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")] };
  assert.deepEqual(keys({ ...filled, stock: { unfinalizedPurchases: 0, purchases: 0, linkedOptions: 3, rateCoversToday: false,
    appliedRateRecent: null } }), ["setup-cost-basis"]);
  assert.deepEqual(keys({ ...filled, stock: { unfinalizedPurchases: 0, purchases: 0, linkedOptions: 0, rateCoversToday: false,
    appliedRateRecent: null } }), []);
});

test("로켓그로스 주문이 있는데 최근 정산 리포트가 없으면 낮은 순위로 알린다(표가 없으면 묻지 않음)", () => {
  const full = { dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")] };
  const item = attentionItems({ ...base, ...full, keyExpiresOn: "2026-12-20", rgSettlement: { growthOrders: true, recentLines: false } })
    .find((i) => i.key === "rg-settlement");
  assert.equal(item?.level, "warn");
  assert.equal(item?.href, "/lab/rg-settlement");
  assert.equal(item?.title, "로켓그로스 정산 리포트를 올리면 수수료·물류비가 실제 값으로 맞춰져요");
  assert.deepEqual(keys({ ...full, rgSettlement: { growthOrders: true, recentLines: true } }), []);
  assert.deepEqual(keys({ ...full, rgSettlement: { growthOrders: false, recentLines: false } }), []);
  assert.deepEqual(keys({ ...full, rgSettlement: null }), []);
  // 긴급 항목이 먼저 온다.
  assert.equal(attentionItems({ ...base, ...full, keyExpiresOn: "2026-12-20", rgSettlement: { growthOrders: true, recentLines: false } })[0].key, "api-key");
});

test("이번 달 판매가 있는데 고정지출(비용 입력·매달 나가는 돈)이 하나도 없으면 낮은 순위로 알린다", () => {
  const reports = [...everyDay("wing_products"), ...everyDay("ads_growth")];
  const fixed = (fixedCosts: AttentionInput["fixedCosts"], orderDays = ["2026-12-03"]) =>
    attentionItems({ ...base, orderDays, dailyReports: reports, fixedCosts });
  const items = fixed({ expenses: 0, recurring: 0 });
  assert.equal(items.at(-1)?.key, "fixed-costs");
  assert.equal(items.at(-1)?.title, "이번 달 고정지출이 하나도 없어요");
  assert.equal(items.at(-1)?.href, "/expenses#recurring");
  assert.equal(fixed({ expenses: 1, recurring: 0 }).some((i) => i.key === "fixed-costs"), false);
  assert.equal(fixed({ expenses: 0, recurring: 2 }).some((i) => i.key === "fixed-costs"), false);
  // 비용 표가 없거나 확인하지 않았으면 알리지 않는다
  assert.equal(fixed(null).some((i) => i.key === "fixed-costs"), false);
  assert.equal(fixed(undefined).some((i) => i.key === "fixed-costs"), false);
  // 이번 달 판매(주문·Wing 파일)가 없으면 알리지 않는다
  assert.equal(attentionItems({ ...base, orderDays: ["2026-11-30"], dailyReports: [], fixedCosts: { expenses: 0, recurring: 0 } })
    .some((i) => i.key === "fixed-costs"), false);
  // Wing 파일만 있어도 이번 달 판매로 본다
  assert.equal(attentionItems({ ...base, dailyReports: [{ report_date: "2026-12-01", source: "wing_products" }], fixedCosts: { expenses: 0, recurring: 0 } })
    .some((i) => i.key === "fixed-costs"), true);
  // 매달 나가는 돈 표가 없으면 설치 안내도 함께
  const setup = fixed({ expenses: 0, recurring: null }).map((i) => i.key);
  assert.ok(setup.includes("setup-recurring") && setup.includes("fixed-costs"));
  assert.equal(fixed({ expenses: 3, recurring: null }).some((i) => i.key === "setup-recurring"), true);
});

test("오늘 입력 · 0원과 미등록, 잠정 구분", () => {
  const day = { revenue: 0, advertising: 0, tentative: false, waiting: [], needsNewFullReport: false };
  assert.deepEqual(todayNeeds(day), []);
  assert.deepEqual(todayNeeds({ ...day, tentative: true, advertising: null }), ["Wing 판매", "광고비"]);
  assert.deepEqual(todayNeeds({ ...day, revenue: null }), ["Wing 판매"]);
});
