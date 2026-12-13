import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { appliedRate, type FxRow, type WeeklyRate } from "../lib/unit-cost.ts";

const ACTOR = "12345678-1234-1234-1234-123456789abc";
const sql = (file: string) => readFileSync(new URL(`../../supabase/${file}.sql`, import.meta.url), "utf8");

test("cost_basis.sql: 등급·비용 옮기기·매입 평균 원가·일별 환율", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid);
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `);
  for (const file of ["schema", "inventory", "selling_costs"]) await db.exec(sql(file));
  const signedIn = () => db.exec(`set role authenticated; set request.jwt.claim.sub = '${ACTOR}'`);
  const rpc = (name: string, ...args: (string | number | null)[]) =>
    db.query(`select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")})`, args);

  // 설치 전에 예전 화면으로 넣어 둔 옵션들
  await signedIn();
  await rpc("stock_save_product", "BAG", "가방", 0);
  await rpc("stock_save_option", "1001", "BAG", "domestic", 20000, 10.8, 3000);   // 옮김
  await rpc("stock_save_option", "1002", "BAG", "growth", 20000, 0, 2600);        // 수수료 0 → 비움(쿠팡 값)
  await rpc("stock_save_option", "1003", "BAG", "growth", 18000, 0, 0);           // 기본값 → 옮기지 않음
  await rpc("stock_save_option", "1004", "BAG", "domestic", 20000, 11, 2500);     // 이미 규칙 있음 → 그대로
  await rpc("stock_save_option", "1007", "BAG", "domestic", 20000, 11, 2800);     // 쿠팡 수수료율 있음 → 물류비만
  await db.exec(`insert into option_cost_rules (vendor_item_id, effective_from, fee_pct, logistics_won) values ('1004', '2026-01-01', 9, 1000)`);
  await db.exec("reset role");
  await db.exec(`insert into option_fee_rates values ('1007', 10.8, '2026-11-01', '2026-11-30', 'api', now())`);

  await t.test("두 번 실행해도 안전하고 기존 비용은 판매비용 이력 첫 줄로 한 번만 옮긴다", async () => {
    await db.exec(sql("cost_basis"));
    await db.exec(sql("cost_basis"));
    const rules = await db.query<{ vendor_item_id: string; effective_from: string; fee_pct: string | null; logistics_won: string | null; vat_excluded: boolean }>(
      "select vendor_item_id, effective_from::text, fee_pct, logistics_won, vat_excluded from option_cost_rules order by 1, 2");
    const shape = (rows: typeof rules.rows) => rows.map((r) => [r.vendor_item_id, r.effective_from,
      r.fee_pct === null ? null : Number(r.fee_pct), r.logistics_won === null ? null : Number(r.logistics_won), r.vat_excluded]);
    // 옛 비용률은 부가세 포함 비율 → ÷1.1 (10.8 → 9.82). 쿠팡 수수료율이 있는 옵션(1007)은 수수료를 옮기지 않음.
    assert.deepEqual(shape(rules.rows), [
      ["1001", "2000-01-01", 9.82, 3000, false],
      ["1002", "2000-01-01", null, 2600, false],
      ["1004", "2026-01-01", 9, 1000, true],
      ["1007", "2000-01-01", null, 2800, false],
    ]);
    const memo = await db.query<{ memo: string }>("select memo from option_cost_rules where vendor_item_id = '1001'");
    assert.equal(memo.rows[0].memo, "재고 화면에서 옮긴 값");
    // 옮긴 줄을 지우고 SQL을 다시 실행해도 되살아나지 않는다(한 번만 옮김).
    await db.exec("delete from option_cost_rules where vendor_item_id = '1001'");
    await db.exec(sql("cost_basis"));
    const again = await db.query<{ vendor_item_id: string }>("select vendor_item_id from option_cost_rules where vendor_item_id = '1001'");
    assert.equal(again.rows.length, 0);
    assert.equal((await db.query("select 1 from app_state where key = 'migrated_stock_option_costs'")).rows.length, 1);
    const grades = await db.query<{ grade: string }>("select grade from stock_options order by vendor_item_id");
    assert.deepEqual(grades.rows.map((r) => r.grade), ["new", "new", "new", "new", "new"]);
  });

  await t.test("옵션 연결에 등급을 저장하고 예전 저장 함수도 등급을 지우지 않는다", async () => {
    await signedIn();
    await rpc("stock_link_option", "1003", "BAG", "growth", 15000, "poor");
    await rpc("stock_link_option", "1005", "BAG", "growth", null, "best");
    await rpc("stock_save_option", "1003", "BAG", "growth", 15000, 0, 0);
    const rows = await db.query<{ vendor_item_id: string; grade: string; sale_price_won: string | null }>(
      "select vendor_item_id, grade, sale_price_won from stock_options where vendor_item_id in ('1003','1005') order by 1");
    assert.deepEqual(rows.rows.map((r) => [r.vendor_item_id, r.grade]), [["1003", "poor"], ["1005", "best"]]);
    await assert.rejects(rpc("stock_link_option", "1006", "BAG", "growth", null, "great"), /check constraint/);
    await db.exec("reset role");
  });

  await t.test("sku_unit_costs: 확정한 날마다 그때까지 확정된 매입의 수량 가중 평균", async () => {
    await signedIn();
    const first = randomUUID(), second = randomUUID(), draft = randomUUID();
    // 1차: 10개 × 20위안, 환율 200 → 상품 40000 + 수수료 1000, 운임 2000 → 43000 / 10 = 4300
    await rpc("stock_create_purchase", first, "공급처", "2026-11-01", null, null, "2026-11-02", "200", 40000, 1000,
      JSON.stringify([{ sku: "BAG", quantity: 10, unit_cny: "20" }]));
    await rpc("stock_finalize_purchase", first, "2026-11-05", 2000, 0, "quantity");
    // 2차: 30개 × 22위안, 환율 190 → 125400 + 3000 + 운임 6000 + 기타 600 → 135000 / 30 = 4500
    await rpc("stock_create_purchase", second, "공급처", "2026-11-20", null, null, "2026-11-21", "190", 125400, 3000,
      JSON.stringify([{ sku: "BAG", quantity: 30, unit_cny: "22" }]));
    await rpc("stock_finalize_purchase", second, "2026-11-25", 6000, 600, "quantity");
    // 확정 안 된 매입은 평균에 들어가지 않는다.
    await rpc("stock_create_purchase", draft, "공급처", "2026-12-01", null, null, "2026-12-01", "100", 100, 0,
      JSON.stringify([{ sku: "BAG", quantity: 1, unit_cny: "1" }]));
    await db.exec("reset role");
    await db.query("update purchase_orders set finalized_at = $2 where id = $1", [first, "2026-11-05T15:30:00Z"]);   // 서울 11/6 00:30
    await db.query("update purchase_orders set finalized_at = $2 where id = $1", [second, "2026-11-25T03:00:00Z"]);
    await signedIn();
    const rows = await db.query<Record<string, string | number>>(
      "select sku, effective_from::text, total_quantity, unit_cost_won, latest_unit_cny, latest_fee_per_unit, latest_freight_per_unit, latest_purchase_rate from sku_unit_costs order by effective_from");
    assert.deepEqual(rows.rows.map((r) => [r.effective_from, Number(r.total_quantity), Number(r.unit_cost_won),
      Number(r.latest_unit_cny), Number(r.latest_fee_per_unit), Number(r.latest_freight_per_unit), Number(r.latest_purchase_rate)]), [
      ["2026-11-06", 10, 4300, 20, 100, 200, 200],
      ["2026-11-25", 40, (43000 + 135000) / 40, 22, 100, 220, 190],
    ]);
    await db.exec("reset role");
  });

  await t.test("sku_unit_costs: 최근 매입에 같은 상품이 여러 줄이면 그 매입 전체로 가중 평균", async () => {
    await signedIn();
    const third = randomUUID();
    // 같은 상품 BAG 두 줄: 10개 × 20위안, 30개 × 24위안 → 평균 23위안. 상품 92000 + 수수료 4000, 운임 4000 → 줄별 수량 배분
    await rpc("stock_create_purchase", third, "공급처", "2026-12-05", null, null, "2026-12-05", "100", 92000, 4000,
      JSON.stringify([{ sku: "BAG", quantity: 10, unit_cny: "20" }, { sku: "BAG", quantity: 30, unit_cny: "24" }]));
    await rpc("stock_finalize_purchase", third, "2026-12-06", 4000, 0, "quantity");
    await db.exec("reset role");
    await db.query("update purchase_orders set finalized_at = $2 where id = $1", [third, "2026-12-06T03:00:00Z"]);
    await signedIn();
    const row = (await db.query<Record<string, string>>(
      "select total_quantity, latest_unit_cny, latest_fee_per_unit, latest_freight_per_unit, latest_purchase_rate from sku_unit_costs where effective_from = '2026-12-06'")).rows[0];
    assert.deepEqual([Number(row.total_quantity), Number(row.latest_unit_cny), Number(row.latest_fee_per_unit),
      Number(row.latest_freight_per_unit), Number(row.latest_purchase_rate)], [80, 23, 100, 100, 100]);
    await db.exec("reset role");
  });

  await t.test("fx_daily: 로그인 사용자는 직접 입력만 쓰고, 시장 환율은 수집기(service_role)만 쓴다", async () => {
    await db.exec("set role service_role");
    await db.exec(`insert into fx_daily (day, source, krw_per_cny, provider) values
      ('2026-12-10', 'market', 196.1, 'frankfurter'), ('2026-12-11', 'market', 196.5, 'frankfurter')`);
    await db.exec("reset role");
    await signedIn();
    await assert.rejects(db.exec(`insert into fx_daily (day, source, krw_per_cny) values ('2026-12-12', 'market', 1)`), /row-level security/);
    await db.exec(`update fx_daily set krw_per_cny = 1 where source = 'market'`);
    await db.exec(`delete from fx_daily where source = 'market'`);
    assert.equal((await db.query("select * from fx_daily where source = 'market' and krw_per_cny > 100")).rows.length, 2,
      "시장 환율은 고치거나 지울 수 없음");
    await db.exec(`insert into fx_daily (day, source, krw_per_cny, memo) values ('2026-12-11', 'manual', 199, '은행')`);
    await assert.rejects(db.exec(`insert into fx_daily (day, source, krw_per_cny) values ('2026-12-13', 'manual', 0)`), /check constraint/);
    // 수집기가 시장 환율을 다시 올려도 직접 입력은 그대로
    await db.exec("reset role; set role service_role");
    await db.exec(`insert into fx_daily (day, source, krw_per_cny, provider) values ('2026-12-11', 'market', 197, 'frankfurter')
      on conflict (day, source) do update set krw_per_cny = excluded.krw_per_cny`);
    await db.exec("reset role");
    const manual = await db.query<{ krw_per_cny: string }>("select krw_per_cny from fx_daily where source = 'manual'");
    assert.deepEqual(manual.rows.map((r) => Number(r.krw_per_cny)), [199]);
    await db.exec("set role anon");
    await assert.rejects(db.query("select * from fx_daily"), /permission denied/);
    await assert.rejects(db.query("select * from sku_unit_costs"), /permission denied/);
    await db.exec("reset role");
  });

  await t.test("fx_applied_rates 는 화면 계산(appliedRate)과 같은 우선순위·주말 규칙", async () => {
    await signedIn();
    await rpc("stock_save_rate", "2026-12-15", "201", "남해운송");
    const result = await db.query<{ day: string; krw_per_cny: string | null; rate_source: string | null; rate_day: string | null }>(
      "select day::text, krw_per_cny, rate_source, rate_day::text from fx_applied_rates('2026-12-09', '2026-12-19')");
    const fx = (await db.query<FxRow>("select day::text, source, krw_per_cny::float8 as krw_per_cny from fx_daily")).rows;
    const weekly = (await db.query<WeeklyRate>("select valid_from::text, valid_to::text, krw_per_cny::float8 as krw_per_cny from weekly_exchange_rates")).rows;
    for (const row of result.rows) {
      const expected = appliedRate(row.day, { fx, weekly });
      assert.deepEqual([row.krw_per_cny === null ? null : Number(row.krw_per_cny), row.rate_source, row.rate_day],
        [expected.rate, expected.source, expected.rateDay], row.day);
    }
    assert.deepEqual(result.rows.map((r) => r.rate_source), [
      null, "market", "manual", "market", "market", "market", "weekly", "weekly", "weekly", "weekly", "weekly",
    ]);
    assert.equal(result.rows[3].rate_day, "2026-12-11", "주말은 이전 시장 환율");
    await db.exec("reset role; set role anon");
    await assert.rejects(db.query("select * from fx_applied_rates('2026-12-01', '2026-12-02')"), /permission denied/);
    await db.exec("reset role");
  });
});
