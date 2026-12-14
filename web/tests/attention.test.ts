import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionItems, type AttentionInput } from "../lib/attention.ts";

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
});

test("설치 안 된 표와 키 만료는 맨 앞(긴급)에 둔다", () => {
  const items = attentionItems({ ...base, dailyReports: null, missingSellingCost: null, keyExpiresOn: "2026-12-20",
    stock: { unfinalizedPurchases: 2, purchases: 3, rateCoversToday: false } });
  assert.deepEqual(items.map((i) => [i.key, i.level]), [
    ["api-key", "urgent"], ["setup-daily", "urgent"], ["setup-costs", "urgent"], ["purchase", "warn"], ["weekly-rate", "warn"],
  ]);
  assert.equal(items[0].title, "쿠팡 API 키가 7일 뒤 만료돼요");
});

test("매입이 하나도 없으면 주간 환율은 묻지 않는다", () => {
  assert.equal(keys({ dailyReports: [...everyDay("wing_products"), ...everyDay("ads_growth")],
    stock: { unfinalizedPurchases: 0, purchases: 0, rateCoversToday: false } }).includes("weekly-rate"), false);
});

import { todayNeeds } from "../lib/attention.ts";
test("오늘 입력 · 0원과 미등록, 잠정 구분",()=>{
  const day = {revenue:0,advertising:0,tentative:false,waiting:[],needsNewFullReport:false};
  assert.deepEqual(todayNeeds(day),[]);
  assert.deepEqual(todayNeeds({...day,tentative:true,advertising:null}),["Wing 판매","광고비"]);
  assert.deepEqual(todayNeeds({...day,revenue:null}),["Wing 판매"]);
});
