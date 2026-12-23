import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { delimitedReport, fileNameDays, isAdProductsReport, parseDailyReport, reportChunks, savedReportMessage, usedFileNameDay, validReport,
  type ParsedDailyReport, type RawDailyReport } from "../lib/daily-reports.ts";
import { readSheets, xlsxBuffer } from "./fixtures/xlsx.ts";
import { dailySales, salesMonthDays, salesPeriod } from "../lib/daily-sales.ts";
import { dailyOrderPreviews } from "../lib/ledger-core.ts";

test("Wing 상품별 파일에서 옵션별 매출(원)과 판매량을 해당 날짜에 넣는다", () => {
  const csv = '\uFEFF옵션 ID,옵션명,판매량,매출(원),총 매출(원)\r\n77,충전형,2,"56,000",58000\r\n78,건전지형,1,22000,22000\r\n합계,,3,78000,80000\r\n';
  const rows = delimitedReport(csv);
  assert.throws(() => parseDailyReport(rows, "wing_products", ""), /기간을 하루로/);
  const [report] = parseDailyReport(rows, "wing_products", "2026-01-02");
  assert.equal(report.amount, 78000);
  assert.equal(report.quantity, 3);
  assert.deepEqual(report.sales_items?.map((item) => item.vendorItemId), ["77", "78"]);
  assert.equal(validReport(report, "2026-01-02"), true);
  assert.equal(validReport(report, "2026-01-01"), false);
  assert.throws(() => parseDailyReport([["날짜", "판매량", "매출(원)"]], "wing_products", ""), /상품별 판매/);
});

test("광고비는 매출성장 화면의 집행 광고비를 그대로 사용한다", () => {
  const rows = parseDailyReport([
    ["날짜", "집행 광고비 (원)", "광고 전환 매출"],
    ["2026.11.02", 61875, 117700],
  ], "ads_growth", "");
  assert.deepEqual(rows, [
    { report_date: "2026-11-02", source: "ads_growth", amount: 61875, quantity: null },
  ]);
  // 캠페인 ID가 있는 상세 보고서도 받는다. 옵션 열이 없으면 날짜별 합계와 빈 옵션별 줄(예전에 올린 옵션별 광고비를 지움).
  assert.deepEqual(parseDailyReport([
    ["날짜", "캠페인 ID", "광고비"], [20261102, 1, 61885], [20261102, 2, "1,000"],
  ], "ads_growth", ""), [{ report_date: "2026-11-02", source: "ads_pa", amount: 62885, quantity: null },
    { report_date: "2026-11-02", source: "ads_products_pa", amount: 0, quantity: null, sales_items: [] }]);
});

test("광고센터 차트 CSV에 연도가 없으면 조회 시작일에서 이어 붙인다", () => {
  const chart = [["Category", "집행 광고비 (원)"], ["12/31(목)", "2100"], ["1/1(금)", "900"]];
  assert.throws(() => parseDailyReport(chart, "ads_growth", ""), /조회 시작일/);
  assert.deepEqual(parseDailyReport(chart, "ads_growth", "2026-12-31").map((r) => r.report_date),
    ["2026-12-31", "2027-01-01"]);
  assert.throws(() => parseDailyReport([chart[0], ["2026-02-30", 900]], "ads_growth", ""), /날짜나 금액/);
});

test("엑셀에 입력된 월 광고비 합계는 소수 첫째 자리까지 저장한다", () => {
  const [row] = parseDailyReport([
    [null, "2026년"],
    [null, "월", "매출", "마진", "광고비"],
    [null, "3월", 2449030, 521625, 540762.2],
    [null, "12월", null, null, null],
    [null, "합계", 2449030, 521625, 540762.2],
  ], "ads_archive_month", "");
  assert.deepEqual(row, { report_date: "2026-03-01", source: "ads_archive_month", amount: 540762.2, quantity: null });
  assert.equal(validReport(row, "2026-12-01"), true);
  assert.equal(validReport({ ...row, report_date: "2026-03-02" }, "2026-12-01"), false);
});

test("판매·광고 장부는 자료가 있는 날짜끼리 차감하고 광고비 0원을 구분한다", () => {
  const days = [
    { date: "2026-11-01", wingSales: 100_000, advertisingSpend: 0 },
    { date: "2026-11-02", wingSales: 50_000, advertisingSpend: null },
    { date: "2026-11-03", wingSales: null, advertisingSpend: 20_000 },
    { date: "2026-11-04", wingSales: 0, advertisingSpend: 1_000 },
    { date: "2026-11-05", wingSales: 80_000, advertisingSpend: 10_000 },
  ];
  assert.equal(dailySales(days[0]).afterAdvertising, 100_000);
  assert.equal(dailySales(days[1]).afterAdvertising, null);
  assert.equal(dailySales(days[3]).afterAdvertising, -1_000);
  assert.deepEqual(salesPeriod(days, "2026-11-04"), {
    revenue: { amount: 150_000, partial: true, tentative: false },
    advertising: { amount: 21_000, partial: true, tentative: false },
    afterAdvertising: { amount: 99_000, partial: true, tentative: false },
  });
});

test("같은 날짜의 판매 파일을 다시 저장하면 광고비를 보존하면서 옵션 내역을 교체한다", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role authenticated; create schema auth; grant usage on schema auth to authenticated;
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
  const bootstrap = readFileSync(new URL("../../supabase/daily_reports.sql", import.meta.url), "utf8")
    .replace("    saved_at timestamptz not null default 'epoch',\n", "")
    .replace("source in ('wing_products', 'wing_seller', 'wing_growth')", "source = 'wing_products'");
  await db.exec(bootstrap);
  await db.exec("set role authenticated;");
  const actor = "12345678-1234-1234-1234-123456789abc";
  const signIn = (user: string) => db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  await signIn(actor);

  const date = "2026-11-02";
  const columns = ["옵션 ID", "상품명", "옵션명", "매출(원)", "판매량"];
  const [original] = parseDailyReport([columns, ["101", "컵", "파랑", 3000, 1], ["102", "컵", "빨강", 4500, 1]], "wing_products", date);
  const [updated] = parseDailyReport([columns, ["101", "컵", "파랑", 6000, 2]], "wing_products", date);
  const [ads] = parseDailyReport([["날짜", "집행 광고비 (원)"], [date, 800]], "ads_growth", "");
  const save = (row: ParsedDailyReport) => {
    assert.ok(validReport(row, date));
    return db.query(`insert into daily_reports (report_date, source, amount, quantity, sales_items)
      values ($1, $2, $3, $4, $5)
      on conflict (owner_id, report_date, source) do update set amount = excluded.amount,
        quantity = excluded.quantity, sales_items = excluded.sales_items`,
    [row.report_date, row.source, row.amount, row.quantity, row.sales_items ? JSON.stringify(row.sales_items) : null]);
  };
  await save(original);
  await db.exec("reset role");
  await db.exec(readFileSync(new URL("../../supabase/daily_reports_order_sources.sql", import.meta.url), "utf8"));
  await db.exec("set role authenticated");
  for (const row of [ads, original, updated, updated]) await save(row);
  const { rows } = await db.query<RawDailyReport>(`select report_date::text, source, amount, quantity, sales_items from daily_reports`);
  assert.equal(rows.length, 2);
  await signIn("12345678-1234-1234-1234-123456789abd");
  assert.equal((await db.query("select * from daily_reports")).rows.length, 0);
  const day = salesMonthDays("2026-11", rows).find((candidate) => candidate.date === date)!;
  assert.deepEqual(day.wingItems, [{ vendorItemId: "101", productName: "컵", name: "파랑", amount: 6000, quantity: 2 }]);
  const { revenue, advertising, afterAdvertising } = dailySales(day);
  assert.deepEqual({ revenue, advertising, afterAdvertising }, { revenue: 6000, advertising: 800, afterAdvertising: 5200 });
  await signIn(actor);
  const [scoped] = parseDailyReport([columns, ["200", "다른 컵", "흰색", 2000, 1]], "wing_growth", date);
  await save(scoped);
  await save(scoped);
  assert.equal((await db.query("select * from daily_reports where source = 'wing_growth'")).rows.length, 1);
});

test("판매방식별 Wing 자료가 해당 채널의 주문만 교체하고 늦은 로켓그로스 주문을 반영한다", () => {
  const date = "2026-12-08";
  const ordered_at = "2026-12-07T15:03:00Z";
  const sellerOrder = { order_id: "1", vendor_item_id: "77", product_name: "컵", source: "api", ordered_at, quantity: 2, order_amount: 6000 };
  const growthOrder = { ...sellerOrder, order_id: "2", source: "rocket_growth_api", quantity: 1, order_amount: 4900 };
  const headers = ["옵션 ID", "상품명", "옵션명", "매출(원)", "판매량", "판매방식"];
  const rowA = ["77", "컵", "파랑", 3500, 1, "판매자배송"];
  const rowB = ["77", "컵", "파랑", 4300, 1, "로켓그로스"];
  const [seller] = parseDailyReport([headers, rowA], "wing_seller", date);
  const [full] = parseDailyReport([headers, rowA, rowB], "wing_products", date);
  assert.equal(validReport(full, date), true);
  assert.throws(() => parseDailyReport([headers, rowB], "wing_seller", date), /판매방식/);
  const day = { date, wingSales: null, advertisingSpend: 1000, wingByChannel: { seller } };
  const first = dailySales(day, dailyOrderPreviews([sellerOrder])[date]);
  assert.deepEqual(first.waiting, ["growth"]);
  assert.equal(first.revenue, 3500);
  const orders = dailyOrderPreviews([sellerOrder, growthOrder]);
  const late = dailySales(day, orders[date]);
  assert.equal(late.revenue, 8400);
  assert.equal(late.afterAdvertising, 7400);
  assert.equal(late.quantity, 2);
  assert.equal(late.tentative, true);
  assert.deepEqual(late.items.map(({ origin, channel }) => [origin, channel]), [["wing", "seller"], ["order", "growth"]]);

  const confirmedDay = { ...day, wingSales: full.amount, wingQuantity: full.quantity, wingItems: full.sales_items!,
    wingSource: "wing_products" as const, wingSavedAt: "2026-12-08T02:00:00Z" };
  const confirmed = dailySales(confirmedDay, orders[date]);
  assert.equal(confirmed.revenue, 7800);
  assert.equal(confirmed.tentative, false);
  const corrected = { ...seller, amount: 3900, sales_items: [{ ...seller.sales_items![0], amount: 3900 }], saved_at: "2026-12-08T02:01:00Z" };
  assert.equal(dailySales({ ...confirmedDay, wingByChannel: { seller: corrected } }, orders[date]).revenue, 8200);
  assert.equal(dailySales({ ...confirmedDay, wingItems: undefined, wingByChannel: { seller: corrected } }, orders[date]).needsNewFullReport, true);
});

// 조사 자료(docs/reference/coupang-formats.md 1절)의 실제 머리글 순서: 18열, 날짜 열 없음.
const WING_HEADERS = ["옵션 ID", "옵션명", "등록상품ID", "카테고리", "판매방식", "매출(원)", "주문", "판매량", "조회", "방문자",
  "장바구니", "구매전환율", "아이템위너 비율(%)", "총 매출(원)", "총 판매수", "총 취소 금액", "총 취소된 상품수", "즉시 취소된 상품수"];

test("Wing 판매분석 옵션별 엑셀(18열, 날짜 없음)을 파일 이름의 날짜로 읽는다", async () => {
  const buffer = await xlsxBuffer([{ sheet: "Sheet1", rows: [
    WING_HEADERS,
    ["93000000001.0", "블랙,FREE", 15000000001, "패션잡화", "로켓그로스", "59,600", 3, 4, 210, 150, 12, "2.0%", 100, "64,000", 5, "4,400", 1, 0],
    [93000000002, "화이트,M", 15000000001, "패션잡화", "판매자배송(판매자로켓)", 29800, 1, 1, 80, 60, 3, "1.7%", 100, 29800, 1, 0, 0, 0],
    ["93000000003", "단일", 15000000002, "생활용품", "로켓그로스", 0, 0, 0, 12, 9, 0, "0.0%", 0, 0, 0, null, null, 0],
  ] }]);
  const [{ data }] = await readSheets(buffer);
  const name = "SELLER_INSIGHTS_VENDOR_ITEM_METRICS_20261201_20261201.xlsx";
  const [report] = parseDailyReport(data, "wing_products", "", name);
  assert.equal(report.report_date, "2026-12-01");
  // 매출(원)이 매출이고 총 매출(원)과 섞이지 않는다.
  assert.equal(report.amount, 59600 + 29800);
  assert.equal(report.quantity, 5);
  assert.deepEqual(report.sales_items, [
    { vendorItemId: "93000000001", name: "블랙,FREE", channel: "growth", amount: 59600, quantity: 4, grossAmount: 64000, cancelAmount: 4400, cancelQuantity: 1 },
    { vendorItemId: "93000000002", name: "화이트,M", channel: "seller", amount: 29800, quantity: 1, grossAmount: 29800, cancelAmount: 0, cancelQuantity: 0 },
    { vendorItemId: "93000000003", name: "단일", channel: "growth", amount: 0, quantity: 0, grossAmount: 0 },
  ]);
  assert.equal(validReport(report, "2026-12-13"), true);
  assert.equal(validReport({ ...report, sales_items: [{ ...report.sales_items![0], cancelQuantity: 1.5 }] }, "2026-12-13"), false);
  // 입력한 조회일이 파일 이름보다 우선한다.
  assert.equal(parseDailyReport(data, "wing_products", "2026-12-02", name)[0].report_date, "2026-12-02");
  // 여러 날짜 파일은 하루를 고르라고 알린다. 날짜가 없으면 조회일을 묻는다.
  assert.throws(() => parseDailyReport(data, "wing_products", "", "VENDOR_ITEM_METRICS_2026-12-01_2026-12-07.xlsx"), /여러 날짜/);
  assert.throws(() => parseDailyReport(data, "wing_products", "", "SELLER_INSIGHTS.xlsx"), /기간을 하루로/);
  // 판매방식별 업로드는 포함 여부로 판정한다.
  assert.equal(parseDailyReport([WING_HEADERS, data[1]], "wing_growth", "2026-12-01")[0].amount, 59600);
  assert.throws(() => parseDailyReport(data, "wing_growth", "2026-12-01"), /판매방식/);
  // "총 취소 금액(원)" 표기도 받는다.
  const alt = WING_HEADERS.map((h) => h === "총 취소 금액" ? "총 취소 금액(원)" : h);
  assert.equal(parseDailyReport([alt, data[1]], "wing_products", "2026-12-01")[0].sales_items![0].cancelAmount, 4400);
  // 매출(원) 열이 없고 총 매출(원)만 있으면 받지 않는다.
  assert.throws(() => parseDailyReport([WING_HEADERS.filter((h) => h !== "매출(원)"), data[1]], "wing_products", "2026-12-01"), /매출\(원\)/);
});

test("파일 이름의 날짜는 8자리·하이픈 날짜만 찾고 다운로드 시각 같은 긴 숫자는 무시한다", () => {
  assert.deepEqual(fileNameDays("A_20261201.xlsx"), ["2026-12-01"]);
  assert.deepEqual(fileNameDays("A_2026-12-01~2026-12-03.csv"), ["2026-12-01", "2026-12-03"]);
  assert.deepEqual(fileNameDays("A_20261213153000.xlsx"), []);
  assert.deepEqual(fileNameDays("A_20261340.xlsx"), []);
  assert.deepEqual(fileNameDays("A_2026-12.xlsx"), []);
});

// 조사 자료 2-A: 매출성장 광고 일별 보고서(1행 머리글).
const AD_HEADERS = ["날짜", "과금 방식", "판매방식", "광고유형", "캠페인 ID", "캠페인명", "광고그룹", "광고집행 상품명", "광고집행 옵션ID",
  "광고전환매출발생 상품명", "광고전환매출발생 옵션ID", "광고 노출 지면", "키워드", "노출수", "클릭수", "광고비", "클릭률",
  "총 주문수(1일)", "총 판매수량(1일)", "총 전환매출액(1일)", "총 주문수(14일)", "총 판매수량(14일)", "총 전환매출액(14일)"];
const adRow = (date: string | number, campaign: string | number, option: string | number, converted: string | number,
  impressions: number | string, clicks: number | string, cost: number | string, revenue1d: number | string, revenue14d: number | string) =>
  [date, "cpc", "3P", "PA", campaign, "캠페인", "새 광고 그룹", "여성 티셔츠", option, "여성 티셔츠", converted, "검색 영역", "-",
    impressions, clicks, cost, "0.3%", 0, 0, revenue1d, 0, 0, revenue14d];

test("매출성장 광고 일별 보고서: 날짜별 광고비 합계와 광고집행 옵션별 광고비를 함께 만든다", async () => {
  const buffer = await xlsxBuffer([{ sheet: "보고서", rows: [
    AD_HEADERS,
    adRow(20261201, "100000001.0", "93000000001.0", "93000000001", 12000, 40, "18,400", "59,600", "89,400"),
    adRow(20261201, "100000001.0", "93000000001.0", "93000000002", "90,938", 4, "3,100", 0, "29,800"),
    adRow("20261201", 100000009, 93000000001, "93000000001", 100, 1, 500, 0, 0),
    adRow(20261202, 100000002, "93000000003", "93000000003", 500, 1, 650, "-", ""),
    adRow(20261202, 100000002, "", "", 10, 0, 50, 0, 0),
  ] }]);
  const [{ data }] = await readSheets(buffer);
  const reports = parseDailyReport(data, "ads_growth", "");
  const totals = reports.filter((r) => r.source === "ads_pa");
  assert.deepEqual(totals, [
    { report_date: "2026-12-01", source: "ads_pa", amount: 22000, quantity: null },
    { report_date: "2026-12-02", source: "ads_pa", amount: 700, quantity: null },
  ]);
  assert.equal(reports.length, 4);
  const products = reports.filter(isAdProductsReport);
  assert.ok(products.every((r) => r.source === "ads_products_pa"));
  assert.deepEqual(products.map((r) => [r.report_date, r.amount]), [["2026-12-01", 22000], ["2026-12-02", 650]]);
  // 두 캠페인에서 같은 옵션을 같은 날 광고하면 더한다. 전환 옵션이 달라도 광고집행 옵션에 붙인다.
  assert.deepEqual(products[0].sales_items, [{ vendorItemId: "93000000001", name: "여성 티셔츠", amount: 22000, quantity: null,
    conversionRevenue1d: 59600, conversionRevenue14d: 89400 + 29800, clicks: 45, impressions: 12000 + 90938 + 100 }]);
  assert.deepEqual(products[1].sales_items.map((i) => [i.vendorItemId, i.conversionRevenue1d, i.conversionRevenue14d]), [["93000000003", 0, 0]]);
  for (const report of reports) assert.equal(validReport(report, "2026-12-13"), true);
  assert.equal(validReport({ ...products[0], amount: 1 }, "2026-12-13"), false);
  assert.equal(validReport({ ...products[0], sales_items: [...products[0].sales_items, products[0].sales_items[0]],
    amount: 44000 }, "2026-12-13"), false);
});

test("신규 구매 고객 확보 보고서(집행 광고비, '광고집행 옵션 ID')와 기간 합계 보고서", () => {
  const nca = [
    ["캠페인 ID", "소재 ID", "소재", "광고집행 옵션 ID", "광고 노출 지면", "노출수", "클릭수", "집행 광고비", "참여수", "평균 재생 시간", "날짜"],
    ["200000001.0", 1, "영상", "93000000001.0", "검색 영역", 1000, 10, "1,200", 3, 4.5, 20261203],
    ["200000001.0", 2, "영상", "93000000001", "비검색 영역", 500, 5, 300, 1, 2, 20261203],
  ];
  const reports = parseDailyReport(nca, "ads_growth", "");
  assert.deepEqual(reports.find((r) => r.source === "ads_nca"), { report_date: "2026-12-03", source: "ads_nca", amount: 1500, quantity: null });
  const [item] = reports.filter(isAdProductsReport)[0].sales_items;
  assert.equal(reports.filter(isAdProductsReport)[0].source, "ads_products_nca");
  assert.deepEqual(item, { vendorItemId: "93000000001", name: "", amount: 1500, quantity: null,
    conversionRevenue1d: null, conversionRevenue14d: null, clicks: 15, impressions: 1500 });
  // 날짜 열이 없는 기간 합계 보고서는 일별 보고서를 요청한다.
  assert.throws(() => parseDailyReport([AD_HEADERS.slice(1), adRow(0, 1, 1, 1, 1, 1, 1, 1, 1).slice(1)], "ads_growth", ""), /일별/);
  assert.throws(() => parseDailyReport([AD_HEADERS, adRow(20261201, 1, "abc", 1, 1, 1, 100, 1, 1)], "ads_growth", ""), /옵션 ID/);
  assert.throws(() => parseDailyReport([AD_HEADERS, adRow(20261201, 1, 1, 1, 1, 1, "많음", 1, 1)], "ads_growth", ""), /광고비/);
});

test("daily_reports_ads_products.sql: 다시 실행해도 안전하고, 상품별 광고비 합계가 맞아야 저장되며 다른 사람·익명은 못 본다", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create schema auth; grant usage on schema auth to authenticated, anon;
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
  await db.exec(readFileSync(new URL("../../supabase/daily_reports.sql", import.meta.url), "utf8"));
  for (let i = 0; i < 2; i++) {
    await db.exec(readFileSync(new URL("../../supabase/daily_reports_ads_products.sql", import.meta.url), "utf8"));
  }
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", ["12345678-1234-1234-1234-123456789abc"]);
  const reports = parseDailyReport([AD_HEADERS, adRow(20261201, 1, 93000000001, 1, 10, 1, "1,000", 0, 0),
    adRow(20261201, 2, 93000000002, 1, 10, 1, 250, 0, 0)], "ads_growth", "");
  const save = (row: ParsedDailyReport) => db.query(`insert into daily_reports (report_date, source, amount, quantity, sales_items)
    values ($1, $2, $3, $4, $5) on conflict (owner_id, report_date, source) do update set amount = excluded.amount,
      sales_items = excluded.sales_items`,
  [row.report_date, row.source, row.amount, row.quantity, row.sales_items ? JSON.stringify(row.sales_items) : null]);
  for (const row of [...reports, ...reports]) await save(row);
  const saved = await db.query<{ source: string; amount: string }>("select source, amount from daily_reports order by source");
  assert.deepEqual(saved.rows.map((r) => [r.source, Number(r.amount)]), [["ads_pa", 1250], ["ads_products_pa", 1250]]);
  const products = reports.filter(isAdProductsReport)[0];
  await assert.rejects(save({ ...products, amount: 999 }), /check constraint/);
  await assert.rejects(save({ ...products, quantity: 1 } as unknown as ParsedDailyReport), /check constraint/);
  // 기존 종류는 그대로 저장된다.
  const [wing] = parseDailyReport([["옵션 ID", "매출(원)", "판매량"], ["1", 100, 1]], "wing_growth", "2026-12-01");
  await save(wing);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", ["12345678-1234-1234-1234-123456789abd"]);
  assert.equal((await db.query("select * from daily_reports")).rows.length, 0);
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query("select * from daily_reports"), /permission denied/);
});

// ---- 리뷰 후 고친 점(회귀 테스트) ----

const NCA_HEADERS = ["캠페인 ID", "광고집행 옵션 ID", "노출수", "클릭수", "집행 광고비", "날짜"];

test("화면 CSV 우선, 없을 때만 상세 보고서 합산", async (t) => {
  const pa = parseDailyReport([AD_HEADERS, adRow(20261201, 1, 93000000001, 1, 10, 1, 1000, 0, 0)], "ads_growth", "");
  const nca = parseDailyReport([NCA_HEADERS, [2, 93000000001, 10, 1, 500, 20261201]], "ads_growth", "");
  const csv = parseDailyReport([["날짜", "집행 광고비 (원)"], ["2026-12-01", 9999], ["2026-12-02", 300]], "ads_growth", "");
  assert.deepEqual(new Set([...pa, ...nca].map((r) => r.source)).size, 4);
  // 서버에 저장하는 키(날짜, 종류)가 겹치지 않는다.
  const all = [...pa, ...nca, ...csv];
  assert.equal(new Set(all.map((r) => `${r.report_date}|${r.source}`)).size, all.length);

  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create schema auth; grant usage on schema auth to authenticated, anon;
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
  await db.exec(readFileSync(new URL("../../supabase/daily_reports.sql", import.meta.url), "utf8"));
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", ["12345678-1234-1234-1234-123456789abc"]);
  for (const row of all) {
    await db.query(`insert into daily_reports (report_date, source, amount, quantity, sales_items) values ($1, $2, $3, $4, $5)
      on conflict (owner_id, report_date, source) do update set amount = excluded.amount`,
    [row.report_date, row.source, row.amount, row.quantity, row.sales_items ? JSON.stringify(row.sales_items) : null]);
  }
  const { rows } = await db.query<RawDailyReport>("select report_date::text, source, amount, quantity, sales_items from daily_reports");
  const days = salesMonthDays("2026-12", rows);
  assert.equal(salesMonthDays("2026-12", [...pa,...nca])[0].advertisingSpend,1500);
  assert.equal(days[0].advertisingSpend, 9999);
  assert.equal(days[0].advertisingSource, "ads_growth");
  assert.equal(days[0].adDetailDifference, 8499);
  // 상세 보고서가 없는 날은 화면 CSV 값을 쓴다.
  assert.deepEqual([days[1].advertisingSpend, days[1].advertisingSource, days[1].adDetailDifference], [300, "ads_growth", undefined]);
});

test("daily_reports SQL 세 파일은 어떤 순서로 다시 실행해도 같은 규칙을 남기고, 저장된 줄이 있어도 깨지지 않는다", async (t) => {
  const read = (name: string) => readFileSync(new URL(`../../supabase/${name}.sql`, import.meta.url), "utf8");
  const common = (text: string) => text.slice(text.indexOf("-- [공통 시작]"), text.indexOf("-- [공통 끝]"));
  const files = ["daily_reports", "daily_reports_order_sources", "daily_reports_ads_products"];
  assert.ok(common(read(files[0])).length > 100);
  for (const name of files.slice(1)) assert.equal(common(read(name)), common(read(files[0])), name);

  const orders = [
    ["daily_reports", "daily_reports_ads_products", "daily_reports_order_sources", "daily_reports", "daily_reports_ads_products"],
    ["daily_reports", "daily_reports_order_sources", "daily_reports_ads_products", "daily_reports_order_sources"],
  ];
  for (const order of orders) {
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(`create role anon; create role authenticated; create schema auth; grant usage on schema auth to authenticated, anon;
      create function auth.uid() returns uuid language sql as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
    const reports = [
      ...parseDailyReport([AD_HEADERS, adRow(20261201, 1, 93000000001, 1, 10, 1, 1000, 0, 0)], "ads_growth", ""),
      ...parseDailyReport([NCA_HEADERS, [2, 93000000001, 10, 1, 500, 20261201]], "ads_growth", ""),
      ...parseDailyReport([["옵션 ID", "매출(원)", "판매량"], ["1", 100, 1]], "wing_seller", "2026-12-01"),
    ];
    for (const [index, name] of order.entries()) {
      await db.exec(read(name));
      if (index === 1) {
        // 줄이 있는 상태에서 나머지 파일을 다시 실행한다.
        await db.exec("set role authenticated");
        await db.query("select set_config('request.jwt.claim.sub', $1, false)", ["12345678-1234-1234-1234-123456789abc"]);
        for (const row of reports) {
          await db.query("insert into daily_reports (report_date, source, amount, quantity, sales_items) values ($1, $2, $3, $4, $5)",
            [row.report_date, row.source, row.amount, row.quantity, row.sales_items ? JSON.stringify(row.sales_items) : null]);
        }
        await db.exec("reset role");
      }
    }
    assert.equal((await db.query("select * from daily_reports")).rows.length, reports.length, order.join(" → "));
    await assert.rejects(db.query(`insert into daily_reports (owner_id, report_date, source, amount, quantity, sales_items)
      values ('12345678-1234-1234-1234-123456789abc', '2026-12-02', 'ads_products_nca', 5, null, '[{"amount": 4}]')`), /check constraint/);
  }
});

test("Wing 보관용 칸의 '-'는 파일을 거부하지 않고, '판매자 배송'처럼 띄어 써도 판매방식을 알아본다", () => {
  const [report] = parseDailyReport([WING_HEADERS,
    ["1", "흰색", 1, "생활", "판매자 배송", 1000, 1, 1, 0, 0, 0, "0%", 0, "-", "-", "-", " - ", 0],
    ["2", "검정", 1, "생활", "로켓 그로스", 2000, 1, 2, 0, 0, 0, "0%", 0, "2,000", 2, "없음", 0, 0]], "wing_products", "2026-12-01");
  assert.deepEqual(report.sales_items!.map((i) => [i.channel, i.grossAmount, i.cancelAmount, i.cancelQuantity]),
    [["seller", undefined, undefined, undefined], ["growth", 2000, undefined, 0]]);
  assert.equal(parseDailyReport([WING_HEADERS, ["1", "흰색", 1, "생활", "판매자 배송", 1000, 1, 1]], "wing_seller", "2026-12-01")[0].amount, 1000);
  assert.equal(validReport(report, "2026-12-13"), true);
});

test("파일 이름의 날짜를 쓰면 저장 메시지에 그 날짜를 보여 주고, 시각·중복 표시는 날짜로 보지 않는다", () => {
  assert.deepEqual(fileNameDays("SELLER_2026-12-01T10-20-30.xlsx"), ["2026-12-01"]);
  assert.deepEqual(fileNameDays("SELLER_20261213(1).xlsx"), ["2026-12-13"]);
  assert.deepEqual(fileNameDays("SELLER_20261213_153000.xlsx"), ["2026-12-13"]);
  const rows = [WING_HEADERS, ["1", "흰색", 1, "생활", "판매자배송", 1000, 1, 1]];
  const name = "SELLER_INSIGHTS_20261201.xlsx";
  assert.equal(usedFileNameDay(rows, "wing_products", "", name), "2026-12-01");
  assert.equal(usedFileNameDay(rows, "wing_products", "2026-12-02", name), null);
  assert.equal(usedFileNameDay([["날짜", ...WING_HEADERS]], "wing_products", "", name), null);
  assert.equal(usedFileNameDay(rows, "ads_growth", "", name), null);
  const reports = parseDailyReport(rows, "wing_products", "", name);
  assert.match(savedReportMessage(reports, (d) => d, usedFileNameDay(rows, "wing_products", "", name)),
    /^파일 이름의 날짜 2026-12-01로 저장했어요\..*2026-12-01 자료를 저장했어요\.$/);
  assert.equal(savedReportMessage(reports, (d) => d), "2026-12-01 자료를 저장했어요.");
  const twoDays = [...reports, { ...reports[0], report_date: "2026-12-03" }, { ...reports[0], report_date: "2026-11-29" }];
  assert.equal(savedReportMessage(twoDays, (d) => d), "3일치(11/29~12/03) 자료를 저장했어요.");
});

test("큰 광고 보고서는 서버 한도 안의 묶음으로 나눠 보낸다", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ report_date: `2026-12-${String(i + 1).padStart(2, "0")}`, pad: "x".repeat(300) }));
  const chunks = reportChunks(rows, 1000);
  assert.ok(chunks.length > 1);
  assert.deepEqual(chunks.flat(), rows);
  assert.ok(chunks.every((chunk) => new TextEncoder().encode(JSON.stringify(chunk)).length < 1100));
  assert.equal(reportChunks(rows).length, 1);
});
