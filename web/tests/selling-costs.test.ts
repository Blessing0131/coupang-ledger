import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { coupangFeeOn, sellingCostOn, sellingCostWon, type CostRule, type FeeRate } from "../lib/selling-costs.ts";

const rates: FeeRate[] = [
  { vendor_item_id: "111", fee_pct: 10.8, first_seen: "2026-10-01", last_seen: "2026-11-15" },
  { vendor_item_id: "111", fee_pct: 7.8, first_seen: "2026-11-16", last_seen: "2026-12-05" },
];
const rule = (from: string, patch: Partial<CostRule> = {}): CostRule => ({
  vendor_item_id: "111", effective_from: from, fee_pct: null, logistics_won: 2000, packing_won: 0, vat_excluded: true, ...patch,
});

test("쿠팡 수수료율은 그날을 포함하는 기간, 없으면 직전 기간, 그것도 없으면 가장 이른 기간", () => {
  assert.equal(coupangFeeOn(rates, "111", "2026-11-01")?.pct, 10.8);
  assert.equal(coupangFeeOn(rates, "111", "2026-11-20")?.pct, 7.8);
  assert.equal(coupangFeeOn(rates, "111", "2026-12-10")?.pct, 7.8);
  assert.equal(coupangFeeOn(rates, "111", "2026-09-01")?.pct, 10.8);
  assert.equal(coupangFeeOn(rates, "999", "2026-11-01"), null);
});

test("직접 입력한 수수료율이 쿠팡 값보다 우선하고, 비워 두면 쿠팡 값을 쓴다", () => {
  const rules = [rule("2000-01-01"), rule("2026-11-20", { fee_pct: 0, logistics_won: 2600 })];
  const before = sellingCostOn("111", "2026-11-10", rules, rates);
  assert.deepEqual([before.feePct, before.feeSource, before.logisticsWon, before.missing], [10.8, "coupang", 2000, []]);
  const after = sellingCostOn("111", "2026-11-25", rules, rates);
  assert.deepEqual([after.feePct, after.feeSource, after.logisticsWon, after.ruleFrom], [0, "manual", 2600, "2026-11-20"]);
});

test("모르는 값은 0원으로 계산하지 않고 대기로 남긴다", () => {
  const none = sellingCostOn("222", "2026-11-25", [], []);
  assert.deepEqual(none.missing, ["fee", "logistics"]);
  assert.equal(sellingCostWon(10000, 1, none).total, null);
  const noLogistics = sellingCostOn("111", "2026-11-25", [rule("2000-01-01", { logistics_won: null })], rates);
  assert.deepEqual(noLogistics.missing, ["logistics"]);
  assert.equal(sellingCostWon(10000, 1, noLogistics).fee, 858);
  assert.equal(sellingCostWon(10000, 1, noLogistics).total, null);
});

test("판매비용 금액은 부가세 포함: 수수료율과 부가세 별도 물류비에 1.1을 곱한다", () => {
  const cost = sellingCostOn("111", "2026-11-01", [rule("2000-01-01", { packing_won: 300 })], rates);
  assert.deepEqual(sellingCostWon(30000, 2, cost), { fee: 3564, logistics: 4400, packing: 600, total: 8564 });
  const vatIncluded = sellingCostOn("111", "2026-11-01", [rule("2000-01-01", { vat_excluded: false })], rates);
  assert.equal(sellingCostWon(30000, 2, vatIncluded).logistics, 4000);
});

test("selling_costs.sql: 다시 실행해도 안전하고, 로그인 사용자는 규칙만 쓰고 수수료율은 읽기만 한다", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
  `);
  for (const file of ["schema", "selling_costs", "selling_costs"]) {
    await db.exec(readFileSync(new URL(`../../supabase/${file}.sql`, import.meta.url), "utf8"));
  }
  await db.exec(`insert into option_fee_rates values ('111', 10.8, '2026-11-01', '2026-11-30', 'api', now())`);
  await db.exec("set role authenticated");
  await db.exec(`insert into option_cost_rules (vendor_item_id, effective_from, logistics_won) values ('111', '2000-01-01', 2600)`);
  await db.exec(`update option_cost_rules set fee_pct = 0 where vendor_item_id = '111'`);
  const saved = await db.query<{ fee_pct: string; packing_won: string; vat_excluded: boolean }>(
    "select fee_pct, packing_won, vat_excluded from option_cost_rules");
  assert.deepEqual(saved.rows.map((r) => [Number(r.fee_pct), Number(r.packing_won), r.vat_excluded]), [[0, 0, true]]);
  assert.equal((await db.query("select * from option_fee_rates")).rows.length, 1);
  await assert.rejects(db.exec(`insert into option_fee_rates values ('222', 9, '2026-11-01', '2026-11-30', 'api', now())`),
    /permission denied/);
  await assert.rejects(db.exec(`insert into option_cost_rules (vendor_item_id, effective_from, fee_pct) values ('111', '2026-12-01', 120)`),
    /check constraint/);
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query("select * from option_cost_rules"), /permission denied/);
});
