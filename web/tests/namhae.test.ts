// 남해운송 주문 → 매입·재고: 엑셀 칸 읽기(개인정보 막기), 매입 줄 초안, 옮기기 제안, 알림, 실제 SQL(데모 DB)
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoDb, DEMO_USER } from "../demo/db.ts";
import { createFakeSupabase, type SqlDb } from "../demo/pg-client.ts";
import { NAMHAE_FAKE_PRIVATE, namhaeExcelSample, xlsxSheets } from "../demo/sample-files.ts";
import { attentionItems, type AttentionInput } from "../lib/attention.ts";
import { isPrivateHeader, namhaeProductKey, parseNamhaeSheet, parseNamhaeWorkbook, readCny, readQuantity } from "../lib/namhae-format.ts";
import { draftFromItems, movePath, moveSuggestions, namhaeAttentionCounts, openOrders, statusesWithoutRule, unlinkedProducts,
  type MoveInput, type NamhaeItemRow, type NamhaeOrderRow, type StatusRule } from "../lib/namhae-stock.ts";
import type { Balance, Lot, Purchase } from "../lib/stock.ts";
import { readSheets, xlsxBuffer } from "./fixtures/xlsx.ts";

const TODAY = "2026-12-13";

test("남해운송 엑셀(추정 형식 샘플): 상품·수량·단가를 읽고 개인정보 칸은 읽지 않는다", async () => {
  const sample = namhaeExcelSample(TODAY);
  const sheets = await readSheets(await xlsxBuffer(xlsxSheets(sample).map(({ sheet, data }) => ({ sheet, rows: data.map((r) => r.map((c) => c === null ? null : (c as { value: string | number }).value)) }))));
  const result = parseNamhaeWorkbook(sheets);
  assert.ok(result.ok);
  assert.deepEqual(result.lines.map((l) => [l.key, l.quantity, l.quantityFrom, l.unitCny, l.priceFrom, l.orderNo, l.status]), [
    ["NH-HOLDER", 70, "excel", "13.9", "excel", "NH26120021", "입고대기"],
    ["상품명:차량용 거치대 실리콘 패드", 150, "excel", "1.2", "excel", "NH26120021", "입고대기"],
  ]);
  assert.deepEqual(result.orders, ["NH26120021"]);
  assert.deepEqual(result.ignoredPrivate, ["수취인명", "수취인 연락처", "수취인 주소", "개인통관고유부호"]);
  assert.equal(result.columns.unitPrice, "단가(위안)");
  assert.equal(result.columns.total, "상품금액(위안)");
  const text = JSON.stringify(result);
  for (const value of NAMHAE_FAKE_PRIVATE) assert.ok(!text.includes(value), value);
});

test("엑셀: 머리글 줄 찾기, 이름 바꿔 쓰기, 합계만 있으면 합계 ÷ 수량", () => {
  const rows = [
    ["남해운송 주문 내역"], [],
    ["*주문번호", "품명", "옵션명", "주문수량", "구매금액", "받는 사람", "휴대폰"],
    ["NH1", "거치대", "블랙", "1,200", "17040", "홍길동", "010-1234-5678"],
    ["NH1", "패드", null, 3, "", "홍길동", "010-1234-5678"],
    [null, null, null, null, "17040"],
  ];
  const result = parseNamhaeSheet(rows);
  assert.ok(result.ok);
  assert.deepEqual(result.lines.map((l) => [l.name, l.quantity, l.unitCny, l.priceFrom]), [["거치대", 1200, "14.2", "excel_total"], ["패드", 3, null, null]]);
  assert.equal(result.skippedRows, 1);
  assert.deepEqual(result.ignoredPrivate, ["받는 사람", "휴대폰"]);
  assert.ok(!JSON.stringify(result).includes("홍길동") && !JSON.stringify(result).includes("010-1234"));
});

test("엑셀: 칸을 알아보지 못하면 찾은 머리글만 알려 주고 자료 값은 보여 주지 않는다", () => {
  const result = parseNamhaeSheet([["품목코드X", "개수X", "받는분성명", "연락처"], ["A-1", 3, "홍길동", "010-1234-5678"]]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.headers, ["품목코드X", "개수X", "받는분성명(개인정보 칸, 읽지 않음)", "연락처(개인정보 칸, 읽지 않음)"]);
  assert.match(result.message, /찾은 칸: 품목코드X, 개수X/);
  assert.ok(!result.message.includes("홍길동") && !result.message.includes("010"));
  // 머리글 줄이 없고 자료만 있으면 아무 칸도 보여 주지 않는다
  const dataOnly = parseNamhaeSheet([["홍길동", "010-1234-5678", "서울시 1234번지"]]);
  assert.ok(!dataOnly.ok && dataOnly.headers.length === 0 && !dataOnly.message.includes("홍길동"));
});

test("엑셀 값 읽기·개인정보 머리글·상품 열쇠", () => {
  assert.deepEqual(["3", "1,200", "3.0", "0", "-1", "2.5", 7].map(readQuantity), [3, 1200, 3, null, null, null, 7]);
  assert.deepEqual(["¥12.50", "1,234.5", 3, 28.499999999, "-1", "abc", "1.23456"].map(readCny), ["12.5", "1234.5", "3", "28.5", null, null, "1.2346"]);
  for (const h of ["수취인명", "수취인 연락처", "주소", "개인통관고유부호", "이메일", "운송장번호", "주문자명"]) assert.ok(isPrivateHeader(h), h);
  for (const h of ["상품명", "상품주소", "상품URL", "통관품명", "수량", "옵션명"]) assert.ok(!isPrivateHeader(h), h);
  assert.equal(namhaeProductKey({ code: " NH-1 ", url: "https://x", name: "a" }), "NH-1");
  assert.equal(namhaeProductKey({ code: "", url: "https://x/1", name: "a" }), "url:https://x/1");
  assert.equal(namhaeProductKey({ code: "", url: null, name: " 실리콘  패드 " }), "상품명:실리콘 패드");
});

// ---------- 매입 줄 초안·옮기기 제안 ----------

const item = (order_no: string, pro_no: string, product_code: string, product_status: string, extra: Partial<NamhaeItemRow> = {}): NamhaeItemRow =>
  ({ order_no, pro_no, product_code, product_name: `상품 ${product_code}`, product_status, shop_order_no: "S", ...extra });
const order = (order_no: string, extra: Partial<NamhaeOrderRow> = {}): NamhaeOrderRow =>
  ({ order_no, order_status: "입고완료", shipping_amount: null, shipping_payment_status: null, updated_at: "", ...extra });
const purchase = (id: string, namhae: string | null, purchased_on = "2026-12-01") =>
  ({ id, namhae_order_no: namhae, purchased_on }) as Purchase;
const lot = (id: string, purchase_id: string, line_no: number, sku: string, quantity = 10) =>
  ({ id, purchase_id, line_no, sku, quantity }) as Lot;
const RULES: StatusRule[] = [
  ["입고대기", "ordered"], ["입고완료", "china"], ["출고완료", "transit"], ["배송완료", "domestic"], ["취소", null],
].map(([status_text, location]) => ({ status_text: status_text!, location: location as StatusRule["location"], kind: "transfer", guessed: true, memo: null }));

test("남해운송 주문 상품 → 매입 줄 초안: 있는 값만 채우고 출처를 단다", () => {
  const lines = draftFromItems([
    item("NH1", "2", "B", "입고대기"),
    item("NH1", "1", "A", "입고완료", { quantity: 5, unit_price_cny: 12.5, price_from_total: false, option_text: "화이트" }),
    item("NH1", "3", "", "입고완료", { quantity: 4, unit_price_cny: "3.25", price_from_total: true }),
  ]);
  assert.deepEqual(lines.map((l) => [l.proNo, l.key, l.quantity, l.quantityFrom, l.unitCny, l.priceFrom, l.option]), [
    ["1", "A", 5, "namhae", "12.5", "namhae", "화이트"],
    ["2", "B", null, null, null, null, null],
    ["3", "상품명:상품", 4, "namhae", "3.25", "namhae_total", null],
  ]);
});

test("매입으로 만들지 않은 주문·연결 안 된 상품", () => {
  const orders = [order("NH1"), order("NH2"), order("NH3", { purchase_skipped: true })];
  assert.deepEqual(openOrders(orders, [purchase("p", "NH1")]).map((o) => o.order_no), ["NH2"]);
  const items = [item("NH1", "1", "A", "x"), item("NH1", "2", "B", "x"), item("NH2", "1", "B", "x"), item("NH3", "1", "C", "x")];
  const lines = [{ purchase_id: "p", line_no: 1, order_no: "NH1", pro_no: "2", product_code: "B", quantity_from: "typed", price_from: "typed" }];
  // A: 연결됨, B(NH1/2): 매입 줄로 씀 → 하지만 NH2/1 의 B 는 아직 → 1개, C: 만들지 않기 주문
  assert.deepEqual(unlinkedProducts(orders, items, [{ product_code: "A", sku: "S-A", memo: null }], lines).map((u) => u.key), ["B"]);
  assert.deepEqual(statusesWithoutRule([order("NH1", { order_status: "보류" })], [item("NH1", "1", "A", " 입고 완료 "), item("NH1", "2", "A", "입고완료")], RULES),
    ["보류"]);  // 띄어쓰기가 달라도 같은 상태로 본다
});

test("이동 경로는 앞으로만, 여러 단계도 차례로", () => {
  assert.deepEqual(movePath("ordered", "transit"), [["ordered", "china"], ["china", "transit"]]);
  assert.deepEqual(movePath("china", "growth"), [["china", "transit"], ["transit", "growth"]]);
  assert.deepEqual(movePath("transit", "china"), []);
  assert.deepEqual(movePath("domestic", "growth"), []);
  assert.deepEqual(movePath("domestic_check", "domestic"), []);
});

function moveInput(extra: Partial<MoveInput> = {}): MoveInput {
  return {
    purchases: [purchase("p1", "NH1"), purchase("p2", null)],
    lots: [lot("l1", "p1", 1, "CLOCK"), lot("l2", "p1", 2, "HOLDER"), lot("l3", "p1", 3, "TUMBLER"), lot("l4", "p2", 1, "CLOCK")],
    balances: [
      { lot_id: "l1", location: "china", quantity: 6 }, { lot_id: "l1", location: "transit", quantity: 4 },
      { lot_id: "l2", location: "ordered", quantity: 10 }, { lot_id: "l3", location: "transit", quantity: 10 },
      { lot_id: "l4", location: "ordered", quantity: 10 },
    ] as Balance[],
    items: [item("NH1", "1", "N-CLOCK", "출고완료"), item("NH1", "2", "N-HOLDER", "배송완료"), item("NH1", "3", "N-TUMBLER", "입고완료")],
    links: [{ product_code: "N-CLOCK", sku: "CLOCK", memo: null }, { product_code: "N-HOLDER", sku: "HOLDER", memo: null },
      { product_code: "N-TUMBLER", sku: "TUMBLER", memo: null }],
    lines: [], rules: RULES,
    options: [{ sku: "HOLDER", channel: "growth" }, { sku: "CLOCK", channel: "domestic" }],
    ...extra,
  };
}

test("옮기기 제안: 상품 연결로 맞추고, 뒤로는 옮기지 않으며, 국내 도착은 고르게 한다", () => {
  const moves = moveSuggestions(moveInput());
  assert.deepEqual(moves.map((m) => [m.lotId, m.from, m.to, m.quantity, m.status, m.choices.join(",")]), [
    ["l1", "china", "transit", 6, "출고완료", "transit"],              // 운송 중 4개는 이미 맞음
    ["l2", "ordered", "growth", 10, "배송완료", "growth,domestic"],    // 로켓그로스로만 파는 상품은 로켓그로스 먼저
  ]);                                                                  // l3: 운송 중인데 남해 상태는 입고완료 → 뒤로 안 옮김. l4: 남해운송 연결 없는 매입
  assert.ok(moves.every((m) => m.matchedBy === "product_link" && m.guessed));
});

test("옮기기 제안: 매입 줄 출처가 있으면 그 남해운송 상품을, 여럿이면 가장 덜 간 상태를 따른다", () => {
  const input = moveInput({
    links: [{ product_code: "N-CLOCK", sku: "CLOCK", memo: null }, { product_code: "N-CLOCK2", sku: "CLOCK", memo: null }],
    items: [item("NH1", "1", "N-CLOCK", "출고완료"), item("NH1", "4", "N-CLOCK2", "입고대기"), item("NH1", "5", "N-X", "배송완료")],
  });
  // 연결로 맞추면 같은 상품의 두 줄 중 덜 간 '입고대기'(주문 완료)를 따른다 → 중국 창고에 있는 재고는 옮기지 않는다
  assert.deepEqual(moveSuggestions(input).filter((m) => m.lotId === "l1"), []);
  // 매입 줄 출처(줄 1 = 남해운송 상품 5)가 있으면 그 상품만 본다: 배송완료 → 국내 도착
  const withLine = moveSuggestions({ ...input, lines: [{ purchase_id: "p1", line_no: 1, order_no: "NH1", pro_no: "5", product_code: "N-X",
    quantity_from: "namhae", price_from: "namhae" }] }).filter((m) => m.lotId === "l1");
  assert.deepEqual(withLine.map((m) => [m.from, m.to, m.choices.join(","), m.matchedBy]),
    [["china", "domestic", "domestic,growth", "purchase_line"], ["transit", "domestic", "domestic,growth", "purchase_line"]]);
  // 규칙이 '옮기지 않음'이거나 없는 상태는 제안하지 않는다
  assert.deepEqual(moveSuggestions(moveInput({ items: [item("NH1", "1", "N-CLOCK", "취소"), item("NH1", "2", "N-HOLDER", "보류")] })), []);
});

test("알림: 남해운송 표가 있을 때만, 고칠 곳으로 바로", () => {
  const base: AttentionInput = { today: TODAY, orderDays: [], dailyReports: [], soldOptions: [], missingSellingCost: [], optionsWithCost: [],
    stock: null, keyExpiresOn: null };
  const recent = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 10, 29 + i)).toISOString().slice(0, 10))
    .flatMap((d) => [{ report_date: d, source: "wing_products" }, { report_date: d, source: "ads_pa" }]);
  const items = attentionItems({ ...base, dailyReports: recent, namhae: { openOrders: 2, unlinkedProducts: 1, moves: 3 } });
  assert.deepEqual(items.map((i) => [i.key, i.title, i.href]), [
    ["namhae-orders", "매입으로 만들지 않은 남해운송 주문 2건", "/purchases#namhae"],
    ["namhae-links", "재고 상품과 연결 안 된 남해운송 상품 1개", "/purchases#namhae-links"],
    ["namhae-moves", "남해운송 상태에 맞춰 옮길 재고 3건", "/inventory#namhae-moves"],
  ]);
  assert.deepEqual(attentionItems({ ...base, dailyReports: recent, namhae: null }), []);
  assert.deepEqual(attentionItems({ ...base, dailyReports: recent, namhae: { openOrders: 0, unlinkedProducts: 0, moves: 0 } }), []);
});

// ---------- 실제 SQL(namhae_stock.sql)과 데모 자료 ----------

test("데모 DB: 남해운송 자료·규칙·권한, 매입 만들기와 옮기기로 알림이 줄어든다", async (t) => {
  const demo = await createDemoDb(TODAY, Date.parse("2026-12-13T15:00:00+09:00"));
  t.after(() => demo.pg.close());
  assert.ok(demo.sqlFiles.includes("namhae_stock.sql"));
  const db = createFakeSupabase(demo.pg as unknown as SqlDb, DEMO_USER);
  const all = async <T>(table: string, columns = "*") => {
    const { data, error } = await db.from(table).select(columns);
    assert.equal(error, null, table);
    return data as T[];
  };
  const counts = async () => {
    const [orders, items, links, rules, lines, purchases, lots, balances, options] = await Promise.all([
      all<NamhaeOrderRow>("namhae_orders"), all<NamhaeItemRow>("namhae_order_items"), all<{ product_code: string; sku: string; memo: null }>("namhae_product_links"),
      all<StatusRule>("namhae_status_rules"), all<MoveInput["lines"][number]>("namhae_purchase_lines"), all<Purchase>("purchase_orders"),
      all<Lot>("stock_lots"), all<Balance>("stock_balances"), all<{ sku: string; channel: "domestic" | "growth" }>("stock_options", "sku,channel"),
    ]);
    const input = { orders, items, links, rules, lines, purchases, lots, balances, options };
    return { counts: namhaeAttentionCounts(input), moves: moveSuggestions(input), rules };
  };
  const before = await counts();
  assert.deepEqual(before.counts, { openOrders: 2, unlinkedProducts: 2, moves: 2 });
  assert.deepEqual(before.moves.map((m) => [m.sku, m.from, m.to, m.status]).sort(),
    [["CLOCK-WH", "china", "transit", "출고완료"], ["TUMBLER-500", "ordered", "china", "입고완료"]]);
  assert.ok(before.rules.find((r) => r.status_text === "출고완료")?.guessed);

  // 매입 만들기(기존 RPC) + 출처·상품 연결 저장(로그인 사용자 권한)
  const id = "7a1d1f00-0000-4000-8000-000000000001";
  const created = await db.rpc("stock_create_purchase", { p_id: id, p_supplier: "남해운송 NH26120015", p_purchase_on: "2026-12-10", p_namhae: "NH26120015",
    p_deposit_on: null, p_paid_on: "2026-12-12", p_rate: "200", p_goods: 300000, p_fee: 0,
    p_lines: [{ sku: "CLOCK-WH", quantity: 40, unit_cny: "28.8" }, { sku: "TUMBLER-500", quantity: 24, unit_cny: "29.9" }] });
  assert.equal(created.error, null);
  assert.equal((await db.from("namhae_purchase_lines").upsert([
    { purchase_id: id, line_no: 1, order_no: "NH26120015", pro_no: "1", product_code: "NH-CLOCK-WH", quantity_from: "namhae", price_from: "namhae" },
    { purchase_id: id, line_no: 2, order_no: "NH26120015", pro_no: "2", product_code: "NH-TB-500S", quantity_from: "namhae", price_from: "typed" },
  ], { onConflict: "purchase_id,line_no" })).error, null);
  assert.equal((await db.from("namhae_product_links").upsert({ product_code: "NH-TB-500S", sku: "TUMBLER-500", memo: null }, { onConflict: "product_code" })).error, null);
  assert.equal((await db.from("namhae_product_links").upsert({ product_code: "X", sku: "NO-SUCH-SKU", memo: null })).error?.code, "23503");
  // 매입으로 만들지 않기(이 칸만 고칠 수 있다)
  assert.equal((await db.from("namhae_orders").update({ purchase_skipped: true }).eq("order_no", "NH26120021")).error, null);
  assert.equal((await db.from("namhae_orders").update({ order_status: "바꿈" }).eq("order_no", "NH26120021")).error?.code, "42501");
  // 규칙 고치기
  assert.equal((await db.from("namhae_status_rules").upsert({ status_text: "입고완료", location: "china", kind: "transfer", guessed: false, memo: null },
    { onConflict: "status_text" })).error, null);

  const mid = await counts();
  // 새 매입(NH26120015)의 시계는 '입고완료' → 주문 완료에서 중국 창고로 옮기라는 제안이 하나 더 생긴다
  assert.deepEqual(mid.counts.openOrders, 0);
  assert.deepEqual(mid.counts.unlinkedProducts, 0);
  assert.equal(mid.moves.length, 3);

  // 제안대로 옮기면(기존 stock_move) 그 제안이 사라진다
  let n = 0;
  for (const move of mid.moves) {
    for (const [index, [from, to]] of movePath(move.from, move.to).entries()) {
      const moved = await db.rpc("stock_move", { p_id: `7a1d1f00-0000-4000-8000-${String(100 + n++ + index * 0).padStart(12, "0")}`,
        p_lot: move.lotId, p_kind: "transfer", p_from: from, p_to: to, p_qty: move.quantity, p_memo: `남해운송 상태: ${move.status}` });
      assert.equal(moved.error, null, JSON.stringify(moved.error));
    }
  }
  assert.equal((await counts()).counts.moves, 0);
});
