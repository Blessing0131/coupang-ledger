import assert from "node:assert/strict";
import { test } from "node:test";
import { delimitedReport, parseDailyReport, validReport } from "../pc/lib/daily-reports.ts";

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
  assert.throws(() => parseDailyReport([
    ["날짜", "캠페인 ID", "광고비"], [20261102, 1, 61885],
  ], "ads_growth", ""), /매출성장 화면/);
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

test("판매자배송으로 등록할 때 로켓그로스 행이 섞이면 알려준다", () => {
  const date = "2026-12-08";
  const headers = ["옵션 ID", "상품명", "옵션명", "매출(원)", "판매량", "판매방식"];
  const rowA = ["77", "컵", "파랑", 3500, 1, "판매자배송"];
  const rowB = ["77", "컵", "파랑", 4300, 1, "로켓그로스"];
  const [full] = parseDailyReport([headers, rowA, rowB], "wing_products", date);
  assert.equal(validReport(full, date), true);
  assert.throws(() => parseDailyReport([headers, rowB], "wing_seller", date), /판매방식/);
});
