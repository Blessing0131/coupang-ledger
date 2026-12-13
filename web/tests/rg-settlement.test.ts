import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { findHeader, incompleteRgOptions, latestCycleEnd, observedRgCosts, parseRgSettlement, usableRgSuggestions, validRgLine, validRgUpload,
  type RgSettlementLine, type RgUpload } from "../lib/rg-settlement.ts";
import { readSheets, xlsxBuffer, type FixtureCell } from "./fixtures/xlsx.ts";

// 조사 자료 3-B: 판매 수수료 리포트(CATEGORY_TR), 머리글 3행.
const FEE_HEADERS = ["주문ID", "등록상품 ID", "옵션ID", "SKU ID", "등록상품명", "옵션명", "카테고리ID", "카테고리명", "거래유형", "정산유형",
  "판매가(A)", "판매수량(B)", "판매액(A*B)", "쿠팡지원할인(C)", "매출금액(A*B-C)", "즉시할인쿠폰(D)", "다운로드쿠폰(E)", "판매자할인쿠폰(D+E)",
  "정산대상액", "판매수수료", "판매수수료 VAT", "매출인식일", "정산주기(종료일)"];
const feeRow = (order: string | number, option: string | number, type: string, price: number, qty: number, fee: number | string, vat: number, day: string) =>
  [order, 15000000001, option, 1, "티셔츠", "블랙,FREE", 1, "패션", type, "주정산", price, qty, price * qty, 0, price * qty, 0, 0, 0,
    price * qty, fee, vat, day, "2026-12-07"];

async function feeWorkbook() {
  return xlsxBuffer([{ sheet: "판매 수수료 리포트", rows: [
    ["로켓그로스 판매 수수료 리포트"],
    ["정산기간: 2026-12-01 ~ 2026-12-07"],
    FEE_HEADERS,
    feeRow("9100000001.0", "93000000001.0", "주문 정산", 14900, 2, "3,000", 300, "2026-12-02"),
    feeRow(9100000002, 93000000001, "주문 정산", 14900, 1, 1500, 150, "2026-12-03"),
    // 정산취소가 양수로 와도 음수로 맞춘다.
    feeRow(9100000002, 93000000001, "주문 정산취소", 14900, 1, 1500, 150, "2026-12-03"),
    feeRow(9100000003, 93000000002, "주문 정산", 9900, 1, 1100, 110, "2026-12-03"),
    [null, null, null],
    ["합계", null, null],
  ] }]);
}

// 조사 자료 3-C: 입출고비/배송비 리포트, 7~8행 두 줄 병합 머리글, 9행부터 자료.
const LOG_TOP: FixtureCell[] = ["주문ID", "배송ID", "등록상품 ID", "옵션ID", "SKU ID", "등록상품명", "옵션명", { value: "카테고리", columnSpan: 2 }, null,
  "개별포장 상품 사이즈", "물류센터", "거래유형", "정산유형", "판매수량", { value: "비용", columnSpan: 3 }, null, null, "주문일", "매출인식일", "정산주기(종료일)"];
const LOG_BOTTOM: FixtureCell[] = [null, null, null, null, null, null, null, "1차", "2차", null, null, null, null, null, "발생비용(A)", "할인가(B)", "추가비용", null, null, null];
const merged = (row: FixtureCell[]) => row.map((cell, i) => (cell !== null && typeof cell !== "object" && LOG_BOTTOM[i] === null && i !== 7 && i !== 14
  ? { value: cell, rowSpan: 2 } : cell));
const logRow = (order: number, shipment: number, option: number | string, type: string, qty: number, cost: number | string, discount: number, extra: number, size = "소형") =>
  [order, shipment, 15000000001, option, 1, "티셔츠", "블랙,FREE", "패션", "상의", size, "덕평", type, "주정산", qty, cost, discount, extra,
    "2026-12-01", "2026-12-02", "2026-12-07"];
const intro = (title: string): FixtureCell[][] => [[title], ["판매자: (생략)"], [], ["합계", 1], [], ["안내: 금액은 부가세 별도"]];

async function logisticsWorkbook() {
  return xlsxBuffer([
    { sheet: "입출고비", rows: [...intro("입출고비"), merged(LOG_TOP), LOG_BOTTOM,
      logRow(9100000001, 5000001, "93000000001.0", "입출고비 정산", 2, "3,300", 300, 0),
      logRow(9100000002, 5000002, 93000000001, "입출고비 정산", 1, 1650, 150, 100),
      logRow(9100000002, 5000002, 93000000001, "입출고비 정산취소", 1, 1650, 150, 100)] },
    { sheet: "배송비", rows: [...intro("배송비"), merged(LOG_TOP), LOG_BOTTOM,
      logRow(9100000001, 5000001, 93000000001, "배송비 정산", 2, 4400, 0, 0)] },
  ]);
}

test("판매 수수료 리포트: 3행 머리글을 찾고 수수료+VAT, 취소 음수로 읽는다", async () => {
  const sheets = await readSheets(await feeWorkbook());
  const { kind, lines } = parseRgSettlement(sheets);
  assert.equal(kind, "fee");
  assert.equal(lines.length, 4);
  assert.deepEqual(lines[0], { report_type: "fee", order_id: "9100000001", shipment_id: "", vendor_item_id: "93000000001",
    transaction_type: "주문 정산", recognized_on: "2026-12-02", seq: 0, settlement_type: "주정산", product_name: "티셔츠",
    option_name: "블랙,FREE", quantity: 2, sales_amount: 29800, fee_won: 3300, fee_vat_won: 300, cost_won: null, size_tier: null,
    cycle_end: "2026-12-07" });
  assert.deepEqual([lines[2].quantity, lines[2].sales_amount, lines[2].fee_won], [-1, -14900, -1650]);
  assert.ok(lines.every(validRgLine));
});

test("입출고비/배송비 리포트: 두 시트, 7~8행 병합 머리글(아래 줄 우선), 비용 = 발생비용 − 할인가 + 추가비용", async () => {
  const sheets = await readSheets(await logisticsWorkbook());
  const header = findHeader(sheets[0].data as never);
  assert.equal(header?.dataStart, 8);
  assert.deepEqual(header?.names.slice(7, 9), ["1차", "2차"]);
  assert.deepEqual(header?.names.slice(14, 17), ["발생비용a", "할인가b", "추가비용"]);
  const { kind, lines, sheets: used } = parseRgSettlement(sheets);
  assert.equal(kind, "warehousing_shipping");
  assert.deepEqual(used, ["입출고비", "배송비"]);
  assert.deepEqual(lines.map((l) => [l.report_type, l.shipment_id, l.quantity, l.cost_won, l.size_tier]), [
    ["warehousing", "5000001", 2, 3000, "소형"],
    ["warehousing", "5000002", 1, 1600, "소형"],
    ["warehousing", "5000002", -1, -1600, "소형"],
    ["shipping", "5000001", 2, 4400, "소형"],
  ]);
  assert.ok(lines.every(validRgLine));
});

test("옵션별 실제 수수료율과 개당 물류비(기간 필터, 취소 차감)", async () => {
  const fee = parseRgSettlement(await readSheets(await feeWorkbook())).lines;
  const logistics = parseRgSettlement(await readSheets(await logisticsWorkbook())).lines;
  const [first, second] = observedRgCosts([...fee, ...logistics], "2026-12-01", "2026-12-31");
  // 옵션 1: 판매 2+1-1=2개, 판매액 29800, 수수료(별도) 3000, 포함 3300.
  assert.deepEqual(first, { vendorItemId: "93000000001", name: "티셔츠 블랙,FREE", quantity: 2, salesAmount: 29800,
    feePctVatExcluded: 10.07, feePctVatIncluded: 11.07, warehousingPerUnitVatExcluded: 1500, shippingPerUnitVatExcluded: 2200,
    logisticsPerUnitVatExcluded: 3700, lines: 7, complete: true });
  // 옵션 2: 물류 리포트가 없으면 물류비는 비워 둔다(0원으로 보지 않음).
  assert.equal(second.vendorItemId, "93000000002");
  assert.equal(second.feePctVatExcluded, 11.11);
  assert.equal(second.logisticsPerUnitVatExcluded, null);
  // 기간 밖은 뺀다.
  assert.deepEqual(observedRgCosts(fee, "2026-12-03", "2026-12-03").find((o) => o.vendorItemId === "93000000001")?.quantity, 0);
  assert.deepEqual(observedRgCosts(fee, "2027-01-01", "2027-01-31"), []);
});

test("정산 리포트가 아니거나 열이 빠지면 쉬운 말로 알린다", () => {
  assert.throws(() => parseRgSettlement([{ sheet: "Sheet1", data: [["날짜", "광고비"], [20261201, 100]] }]), /옵션ID 머리글/);
  assert.throws(() => parseRgSettlement([{ sheet: "판매", data: [FEE_HEADERS.filter((h) => h !== "판매수수료 VAT"),
    feeRow(1, 1, "주문 정산", 1, 1, 1, 0, "2026-12-01")] }]), /판매수수료 VAT/);
  assert.throws(() => parseRgSettlement([{ sheet: "판매", data: [FEE_HEADERS,
    feeRow(1, "옵션", "주문 정산", 1, 1, 1, 0, "2026-12-01")] }]), /2번째 줄/);
});

test("rg_settlement.sql: 다시 실행해도 안전하고, 같은 파일을 다시 올리면 덮어쓰며, 익명은 못 본다", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  for (const file of ["schema", "rg_settlement", "rg_settlement"]) {
    await db.exec(readFileSync(new URL(`../../supabase/${file}.sql`, import.meta.url), "utf8"));
  }
  const fee = parseRgSettlement(await readSheets(await feeWorkbook())).lines;
  const columns = Object.keys(fee[0]) as (keyof RgSettlementLine)[];
  const save = async (lines: RgSettlementLine[]) => {
    for (const line of lines) {
      await db.query(`insert into rg_settlement_lines (${columns.join(",")}) values (${columns.map((_, i) => `$${i + 1}`).join(",")})
        on conflict (report_type, order_id, shipment_id, vendor_item_id, transaction_type, recognized_on, seq)
        do update set quantity = excluded.quantity, fee_won = excluded.fee_won, uploaded_at = now()`, columns.map((c) => line[c]));
    }
  };
  await db.exec("set role authenticated");
  await save(fee);
  await save(fee);
  assert.equal((await db.query("select * from rg_settlement_lines")).rows.length, 4);
  await assert.rejects(save([{ ...fee[0], seq: 1, cost_won: 100 }]), /check constraint/);
  await assert.rejects(save([{ ...fee[0], seq: 1, vendor_item_id: "abc" }]), /check constraint/);
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query("select * from rg_settlement_lines"), /permission denied/);
});

// ---- 리뷰 후 고친 점(회귀 테스트) ----

test("필수 숫자 칸(판매수수료·판매액·발생비용·판매수량)이 비었거나 '-'면 0원으로 보지 않고 읽지 못한 줄로 센다", async () => {
  const fee = parseRgSettlement([{ sheet: "판매", data: [FEE_HEADERS,
    feeRow(1, 11, "주문 정산", 10000, 1, 1000, 100, "2026-12-01"),
    feeRow(2, 22, "주문 정산", 10000, 1, "-", 0, "2026-12-01"),
    feeRow(3, 22, "주문 정산", 10000, 1, 900, 90, "2026-12-01"),
    feeRow(4, 33, "주문 정산", 10000, 1, "", 0, "2026-12-01")] }]);
  assert.deepEqual([fee.lines.length, fee.skipped, fee.incompleteOptions], [2, 2, ["22", "33"]]);
  assert.deepEqual(fee.skippedExamples, ["'판매' 시트 3번째 줄", "'판매' 시트 5번째 줄"]);

  const sheets = await readSheets(await xlsxBuffer([{ sheet: "입출고비", rows: [...intro("입출고비"), merged(LOG_TOP), LOG_BOTTOM,
    logRow(1, 1, 44, "입출고비 정산", 1, "-", 0, 0),
    [...logRow(2, 2, 55, "입출고비 정산", 1, 1650, 0, 0).slice(0, 13), "", 1650, null, null, "2026-12-01", "2026-12-02", "2026-12-07"],
    // 할인가·추가비용이 비면 0원으로 본다.
    [...logRow(3, 3, 66, "입출고비 정산", 1, 1650, 0, 0).slice(0, 15), null, "-", "2026-12-01", "2026-12-02", "2026-12-07"]] }]));
  const logistics = parseRgSettlement(sheets);
  assert.deepEqual(logistics.lines.map((l) => [l.vendor_item_id, l.cost_won]), [["66", 1650]]);
  assert.deepEqual([logistics.skipped, logistics.incompleteOptions], [2, ["44", "55"]]);

  // 읽지 못한 줄이 있던 옵션은 추천값을 만들지 않는다.
  const costs = observedRgCosts(fee.lines, "2026-12-01", "2026-12-31", fee.incompleteOptions);
  assert.deepEqual(costs.map((o) => [o.vendorItemId, o.complete]), [["11", true], ["22", false]]);
  assert.deepEqual(usableRgSuggestions(costs).map((o) => o.vendorItemId), ["11"]);
  assert.throws(() => parseRgSettlement([{ sheet: "판매", data: [FEE_HEADERS, feeRow(1, 1, "주문 정산", 1, 1, "-", 0, "2026-12-01")] }]),
    /읽지 못한 줄 1개.*2번째 줄/);
});

test("일부만 저장된 업로드의 옵션은 추천에서 빠지고, 업로드 기록 형식을 확인한다", () => {
  const base = { report_type: "fee", order_id: "1", shipment_id: "", transaction_type: "주문 정산", recognized_on: "2026-12-02", seq: 0,
    settlement_type: null, product_name: "", option_name: "", quantity: 1, sales_amount: 10000, fee_won: 1100, fee_vat_won: 100,
    cost_won: null, size_tier: null, cycle_end: "2026-12-07" } as const;
  const lines: RgSettlementLine[] = [{ ...base, vendor_item_id: "1", upload_id: "a" }, { ...base, vendor_item_id: "2", upload_id: "b" },
    { ...base, vendor_item_id: "3", upload_id: "c", cycle_end: "2026-12-14" }];
  const upload = (id: string, saved: number, incomplete: string[] = []): RgUpload => ({ upload_id: id, report_kind: "fee", cycle_end: "2026-12-07",
    file_hash: "0".repeat(64), file_name: "a.xlsx", expected_lines: 10, saved_lines: saved, skipped_lines: incomplete.length, incomplete_options: incomplete });
  const incomplete = incompleteRgOptions(lines, [upload("a", 10), upload("b", 4), upload("c", 10, ["3"])]);
  assert.deepEqual([...incomplete].sort(), ["2", "3"]);
  assert.deepEqual(usableRgSuggestions(observedRgCosts(lines, "2026-12-01", "2026-12-31", incomplete)).map((o) => o.vendorItemId), ["1"]);
  assert.equal(latestCycleEnd(lines), "2026-12-14");
  const start = { report_kind: "fee" as const, cycle_end: "2026-12-07", file_hash: "a".repeat(64), file_name: "a.xlsx",
    expected_lines: 3, skipped_lines: 0, incomplete_options: [] };
  assert.equal(validRgUpload(start), true);
  assert.equal(validRgUpload({ ...start, file_hash: "xyz" }), false);
  assert.equal(validRgUpload({ ...start, expected_lines: 0 }), false);
  assert.equal(validRgUpload({ ...start, incomplete_options: ["옵션"] }), false);
});

test("rg_settlement.sql: 업로드 기록을 지우면 그 업로드의 줄도 지워지고(다시 올리기), 예전 표에 다시 실행해도 안전하다", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  // 업로드 기록이 없던 예전 표를 먼저 만든 뒤 지금 파일을 실행한다.
  const sql = readFileSync(new URL("../../supabase/rg_settlement.sql", import.meta.url), "utf8");
  const old = sql.slice(0, sql.indexOf("create table if not exists public.rg_settlement_uploads"))
    + sql.slice(sql.indexOf("create table if not exists public.rg_settlement_lines"), sql.indexOf("alter table public.rg_settlement_lines add column"))
    + "commit;";
  await db.exec(readFileSync(new URL("../../supabase/schema.sql", import.meta.url), "utf8"));
  await db.exec(old);
  await db.exec(`insert into rg_settlement_lines (report_type, order_id, vendor_item_id, transaction_type, recognized_on, quantity,
    sales_amount, fee_won, fee_vat_won) values ('fee', '9', '9', '주문 정산', '2026-11-01', 1, 1000, 110, 10)`);
  await db.exec(sql);
  await db.exec(sql);
  await db.exec("set role authenticated");
  const hash = "b".repeat(64);
  const upload = async () => (await db.query<{ upload_id: string }>(`insert into rg_settlement_uploads (report_kind, cycle_end, file_hash, expected_lines)
    values ('fee', '2026-12-07', $1, 2) returning upload_id`, [hash])).rows[0].upload_id;
  const first = await upload();
  for (const order of ["1", "2"]) {
    await db.query(`insert into rg_settlement_lines (report_type, order_id, vendor_item_id, transaction_type, recognized_on, quantity,
      sales_amount, fee_won, fee_vat_won, upload_id) values ('fee', $1, '5', '주문 정산', '2026-12-02', 1, 1000, 110, 10, $2)`, [order, first]);
  }
  // 같은 파일을 다시 올리면: 예전 기록 삭제 → 줄도 함께 삭제 → 새로 넣은 줄만 남는다.
  await db.query("delete from rg_settlement_uploads where report_kind = 'fee' and file_hash = $1 and cycle_end = '2026-12-07'", [hash]);
  const second = await upload();
  await db.query(`insert into rg_settlement_lines (report_type, order_id, vendor_item_id, transaction_type, recognized_on, quantity,
    sales_amount, fee_won, fee_vat_won, upload_id) values ('fee', '1', '5', '주문 정산', '2026-12-02', 1, 1000, 110, 10, $1)`, [second]);
  const left = await db.query<{ order_id: string; upload_id: string | null }>("select order_id, upload_id from rg_settlement_lines order by order_id");
  assert.deepEqual(left.rows, [{ order_id: "1", upload_id: second }, { order_id: "9", upload_id: null }]);
  await assert.rejects(db.query("insert into rg_settlement_uploads (report_kind, file_hash, expected_lines) values ('fee', 'nothex', 1)"), /check constraint/);
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query("select * from rg_settlement_uploads"), /permission denied/);
});
