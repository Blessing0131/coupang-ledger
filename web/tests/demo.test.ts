// 개발자 검토 모드: 가짜 Supabase 클라이언트, 가짜 자료, 샘플 업로드 파일
import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readSheet } from "read-excel-file/node";
import writeXlsxFile from "write-excel-file/node";
import { createDemoDb, DEMO_USER } from "../demo/db.ts";
import { createFakeSupabase, type SqlDb } from "../demo/pg-client.ts";
import { adsDailySample, adsReportSample, RG_FEE_PCT, RG_UNIT_COSTS, rgFeeSample, rgLines, rgLogisticsSample, toCsv, wingSample,
  xlsxSheets } from "../demo/sample-files.ts";
import { buildDemoSeed, demoWorld, wingLines, type Row } from "../demo/seed.ts";
import { delimitedReport, parseDailyReport, validReport, type RawDailyReport } from "../lib/daily-reports.ts";
import { readSheets } from "./fixtures/xlsx.ts";
import { observedRgCosts, parseRgSettlement, usableRgSuggestions, validRgLine } from "../lib/rg-settlement.ts";

const TODAY = "2026-12-13";
const NOW = Date.parse("2026-12-13T15:00:00+09:00");
const USER = { id: "11111111-2222-4333-8444-555555555555", email: "t@example.invalid" };

async function smallDb() {
  const pg = new PGlite();
  await pg.exec(`
    set timezone = 'UTC';
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    create table parent (id text primary key, label text not null);
    create table child (id bigint generated always as identity primary key, parent_id text not null references parent,
      owner_id uuid not null default auth.uid(), qty integer not null default 1, note text, data jsonb, at timestamptz,
      unique (parent_id, owner_id));
    create table locked (id int primary key);
    alter table child enable row level security;
    create policy own on child for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
    grant select on parent to authenticated;
    grant select, insert, update, delete on child to authenticated;
    insert into parent values ('a', '가'), ('b', '나'), ('c', '다');
    create function add_child(p_parent text, p_qty integer) returns void language plpgsql security definer as $$
      begin
        if p_qty < 0 then raise exception '수량을 확인해 주세요.'; end if;
        insert into child (parent_id, owner_id, qty) values (p_parent, auth.uid(), p_qty);
      end $$;
    create function count_children() returns integer language sql as $$ select count(*)::integer from child $$;
    grant execute on function add_child(text, integer), count_children() to authenticated;
  `);
  return pg;
}

test("가짜 Supabase 클라이언트: 조회·필터·정렬·쪽 나누기", async (t) => {
  const pg = await smallDb();
  t.after(() => pg.close());
  const db = createFakeSupabase(pg as unknown as SqlDb, USER);

  const all = await db.from("parent").select("id,label").order("id", { ascending: false });
  assert.equal(all.error, null);
  assert.deepEqual(all.data?.map((r) => r.id), ["c", "b", "a"]);
  assert.deepEqual((await db.from("parent").select("id").in("id", ["a", "c"]).order("id")).data, [{ id: "a" }, { id: "c" }]);
  assert.deepEqual((await db.from("parent").select("id").in("id", [])).data, []);
  assert.deepEqual((await db.from("parent").select("id").neq("id", "a").gte("id", "b").lt("id", "c")).data, [{ id: "b" }]);
  assert.deepEqual((await db.from("parent").select("key:id").order("id").range(1, 1)).data, [{ key: "b" }]);
  assert.deepEqual((await db.from("parent").select("id").order("id").limit(1)).data, [{ id: "a" }]);
  assert.deepEqual((await db.from("parent").select("label").eq("id", "a").maybeSingle()).data, { label: "가" });
  assert.equal((await db.from("parent").select("label").eq("id", "zz").maybeSingle()).data, null);
  assert.equal((await db.from("parent").select("label").single()).error?.code, "PGRST116");
  assert.deepEqual((await db.from("parent").select("id").not("id", "eq", "a").order("id")).data, [{ id: "b" }, { id: "c" }]);
  assert.deepEqual((await db.from("parent").select("id").not("id", "in", "(a,b)")).data, [{ id: "c" }]);
  assert.deepEqual((await db.from("parent").select("id").not("label", "is", null).eq("id", "a")).data, [{ id: "a" }]);
});

test("가짜 Supabase 클라이언트: 쓰기·upsert·행 수준 보안·함수·오류", async (t) => {
  const pg = await smallDb();
  t.after(() => pg.close());
  const db = createFakeSupabase(pg as unknown as SqlDb, USER);
  const other = createFakeSupabase(pg as unknown as SqlDb, { ...USER, id: "99999999-2222-4333-8444-555555555555" });

  // owner_id 는 기본값(auth.uid())으로 채워지고, 같은 줄을 다시 올리면 덮어쓴다.
  const rows = [{ parent_id: "a", qty: 2, data: [{ x: 1 }], at: "2026-12-13T09:00:00+09:00" }, { parent_id: "b", note: "메모" }];
  assert.equal((await db.from("child").upsert(rows, { onConflict: "parent_id,owner_id", defaultToNull: false })).error, null);
  assert.equal((await db.from("child").upsert({ parent_id: "a", qty: 5 }, { onConflict: "parent_id,owner_id" })).error, null);
  const mine = await db.from("child").select("parent_id,qty,note,data,at").order("parent_id");
  assert.deepEqual(mine.data, [
    { parent_id: "a", qty: 5, note: null, data: [{ x: 1 }], at: "2026-12-13T00:00:00+00:00" },
    { parent_id: "b", qty: 1, note: "메모", data: null, at: null },
  ]);
  // 다른 사용자는 행 수준 보안 때문에 보지 못한다.
  assert.deepEqual((await other.from("child").select("parent_id")).data, []);

  const embedded = await db.from("child").select("qty,parent!inner(label)").eq("parent.label", "가");
  assert.deepEqual(embedded.data, [{ qty: 5, parent: { label: "가" } }]);

  assert.equal((await db.from("child").update({ note: "바꿈" }).eq("parent_id", "b")).error, null);
  const inserted = await db.from("child").insert({ parent_id: "c", qty: 3 }).select("parent_id,qty");
  assert.deepEqual(inserted.data, [{ parent_id: "c", qty: 3 }]);
  assert.equal((await db.from("child").delete().eq("parent_id", "c")).error, null);
  assert.deepEqual((await db.from("child").select("parent_id,note").order("parent_id")).data,
    [{ parent_id: "a", note: null }, { parent_id: "b", note: "바꿈" }]);

  assert.equal((await db.rpc("add_child", { p_parent: "c", p_qty: 4 })).error, null);
  assert.equal((await db.rpc("count_children")).data, 3);
  const raised = await db.rpc("add_child", { p_parent: "c", p_qty: -1 });
  assert.equal(raised.error?.code, "P0001");
  assert.equal(raised.error?.message, "수량을 확인해 주세요.");
  assert.equal((await db.rpc("missing_fn", {})).error?.code, "PGRST202");
  assert.equal((await db.from("missing_table").select("*")).error?.code, "PGRST205");
  assert.equal((await db.from("locked").select("*")).error?.code, "42501");
  assert.equal((await db.from("parent").insert({ id: "d", label: "라" })).error?.code, "42501");
  // 실패한 요청은 되돌린다.
  assert.equal((await db.from("child").insert([{ parent_id: "d" }])).error?.code, "23503");
  assert.deepEqual((await db.auth.getUser()).data.user?.id, USER.id);
});

test("가짜 자료: 수집기와 같은 줄 모양, 일부러 비운 입력", () => {
  const seed = buildDemoSeed(TODAY, USER.id, NOW);
  const table = (name: string) => seed.tables.find(([t]) => t === name)?.[1] ?? [];
  const orders = table("orders");
  const growth = orders.filter((o) => o.source === "rocket_growth_api");
  assert.ok(growth.length > 30 && orders.length - growth.length > 300);
  for (const o of growth) {
    assert.match(String(o.order_item_key), /^rg:\d+:\d+$/);
    assert.equal(o.order_item_key, `${o.shipment_box_id}:${o.vendor_item_id}`);
    assert.equal(o.status, "");
  }
  for (const o of orders) assert.match(String(o.ordered_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/);
  assert.ok(orders.every((o) => String(o.ordered_at).slice(0, 10) <= TODAY));
  assert.ok(growth.some((o) => String(o.product_name).includes("반품 재판매")));
  assert.ok(table("sales").every((s) => s.source === "api" && String(s.recognition_date) < TODAY));
  assert.ok(table("option_fee_rates").every((r) => r.source === "api"));

  const reports = table("daily_reports") as unknown as RawDailyReport[];
  assert.ok(reports.every((r) => validReport(r, TODAY)), "일별 자료는 업로드 검사를 통과해야 한다");
  const has = (day: string, source: string) => reports.some((r) => r.report_date === day && r.source === source);
  for (const day of seed.plan.missingWingDays) assert.ok(!has(day, "wing_products"));
  for (const day of seed.plan.missingAdDays) assert.ok(!has(day, "ads_growth"));
  assert.ok(has(seed.plan.sellerOnlyDay, "wing_seller") && !has(seed.plan.sellerOnlyDay, "wing_growth"));
  // 같은 날짜에는 언제 만들어도 같은 자료
  assert.deepEqual(buildDemoSeed(TODAY, USER.id, NOW).tables, seed.tables);
  const state = table("app_state") as Row[];
  assert.equal(state.find((s) => s.key === "key_expires_on")?.value, "2026-12-23");
});

test("샘플 파일: 지금 업로드가 읽는 형식이고 가짜 주문과 금액이 맞다", async () => {
  const world = demoWorld(TODAY, NOW);
  const day = "2026-12-12";
  const sheet = wingSample(world, day);
  const buffer = await writeXlsxFile(sheet.rows).toBuffer();
  const rows = await readSheet(buffer);
  assert.deepEqual(rows[0].slice(0, 6), ["옵션 ID", "옵션명", "등록상품ID", "카테고리", "판매방식", "매출(원)"]);
  const [report] = parseDailyReport(rows, "wing_products", day);
  const expected = wingLines(world, day);
  assert.equal(report.amount, expected.reduce((s, l) => s + l.amount, 0));
  assert.ok(validReport(report, TODAY));
  assert.ok(report.sales_items?.some((i) => i.channel === "growth") && report.sales_items.some((i) => i.channel === "seller"));
  assert.ok(report.sales_items?.some((i) => /^\d{8}$/.test(i.name)), "반품 재판매 옵션명은 8자리 숫자");

  const growthOnly = wingSample(world, day, "growth");
  const parsed = parseDailyReport(await readSheet(await writeXlsxFile(growthOnly.rows).toBuffer()), "wing_growth", day);
  assert.ok(parsed[0].sales_items?.every((i) => i.channel === "growth"));

  const csv = toCsv(adsDailySample(TODAY).rows);
  assert.ok(csv.startsWith("\uFEFF"));
  const ads = parseDailyReport(delimitedReport(csv), "ads_growth", "");
  assert.equal(ads.length, 14);
  assert.ok(ads.every((r) => validReport(r, TODAY)));

  const report43 = adsReportSample(TODAY);
  assert.equal(report43.rows[0].length, 44);
  assert.equal(report43.rows[0][0], "날짜");
  const adTotal = (d: string) => report43.rows.slice(1).filter((r) => String(r[0]) === d.replaceAll("-", ""))
    .reduce((s, r) => s + Number(r[report43.rows[0].indexOf("광고비")]), 0);
  assert.equal(adTotal("2026-12-10"), ads.find((r) => r.report_date === "2026-12-10")?.amount);
});

test("샘플 파일: 로켓그로스 정산 리포트 두 종류를 장부가 읽고 판매비용 추천값이 나온다", async () => {
  const world = demoWorld(TODAY, NOW);
  const lines = rgLines(world);
  assert.ok(lines.length > 5 && lines.every((l) => l.recognizedOn < TODAY));
  const read = async (sample: ReturnType<typeof rgFeeSample>) => readSheets(await writeXlsxFile(xlsxSheets(sample)).toBuffer());
  const fee = parseRgSettlement(await read(rgFeeSample(world)));
  assert.equal(fee.kind, "fee");
  assert.equal(fee.skipped, 0);
  assert.equal(fee.lines.length, lines.length);
  const logistics = parseRgSettlement(await read(rgLogisticsSample(world)));
  assert.equal(logistics.kind, "warehousing_shipping");
  assert.deepEqual(logistics.sheets, ["입출고비", "배송비"]);
  assert.equal(logistics.skipped, 0);
  assert.ok([...fee.lines, ...logistics.lines].every(validRgLine));
  const costs = usableRgSuggestions(observedRgCosts([...fee.lines, ...logistics.lines], "2000-01-01", TODAY));
  assert.ok(costs.length > 0);
  for (const option of costs) {
    const unit = RG_UNIT_COSTS[lines.find((l) => l.option.vendorItemId === option.vendorItemId)!.option.product];
    assert.ok(Math.abs(option.feePctVatExcluded! - RG_FEE_PCT) < 0.05, `수수료율 ${option.feePctVatExcluded}`);
    assert.equal(option.logisticsPerUnitVatExcluded, unit.warehousing + unit.shipping);
  }
});

test("데모 장부: 실제 SQL 설치, 재고 함수와 알림 재료", async (t) => {
  const demo = await createDemoDb(TODAY, NOW);
  t.after(() => demo.pg.close());
  assert.deepEqual(demo.sqlFiles.slice(0, 4), ["schema.sql", "daily_reports.sql", "inventory.sql", "selling_costs.sql"]);
  const db = createFakeSupabase(demo.pg as unknown as SqlDb, DEMO_USER);
  const purchases = await db.from("purchase_orders").select("id,finalized_at");
  assert.equal(purchases.data?.length, 2);
  assert.equal(purchases.data?.filter((p) => !p.finalized_at).length, 1);
  assert.ok(((await db.from("inventory_sale_costs").select("sale_key")).data ?? []).length > 0);
  const missingRule = await db.from("option_cost_rules").select("vendor_item_id").eq("vendor_item_id", "87412300051");
  assert.deepEqual(missingRule.data, []);
  // 사용자가 화면에서 하는 저장: 판매비용 → 알림 대상에서 빠짐
  const saved = await db.from("option_cost_rules").upsert({ vendor_item_id: "87412300051", effective_from: "2000-01-01", fee_pct: null,
    logistics_won: 3000, packing_won: 0, vat_excluded: false, memo: null, saved_at: new Date(NOW).toISOString() },
  { onConflict: "vendor_item_id,effective_from" });
  assert.equal(saved.error, null);
  // 배열 칸(text[])도 PostgREST처럼 JS 배열로 저장한다(로켓그로스 정산 리포트 업로드 기록).
  const upload = await db.from("rg_settlement_uploads").insert({ report_kind: "fee", cycle_end: "2026-12-13", file_hash: "a".repeat(64),
    file_name: "a.xlsx", expected_lines: 1, skipped_lines: 1, incomplete_options: ["123", "4\"5"] }).select("upload_id,incomplete_options").single();
  assert.equal(upload.error, null);
  assert.deepEqual((upload.data as { incomplete_options: string[] }).incomplete_options, ["123", "4\"5"]);
  // 줄 수만 세기(select(..., { count: "exact", head: true })): 업로드 기록의 저장된 줄 수에 쓴다.
  const counted = await db.from("rg_settlement_uploads").select("upload_id", { count: "exact", head: true }).eq("report_kind", "fee");
  assert.equal(counted.error, null);
  assert.equal(counted.count, 1);
  assert.equal(counted.data, null);
  // 수집기만 쓰는 표는 로그인 사용자가 바꿀 수 없다.
  assert.equal((await db.from("orders").delete().eq("source", "api")).error?.code, "42501");
});
