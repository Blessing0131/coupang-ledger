/**
 * 같은 원본 데이터로 계산했을 때 웹(TypeScript)과 수집기(Python)의 장부 숫자가 같은지 확인한다.
 *
 * 준비(collector 폴더에서):
 *   python -m ledger run --mock --today 2026-11-26
 *   python -m ledger demo-costs
 *   python -m ledger export --today 2026-11-26   (web/data/snapshot.json → tests/fixtures/snapshot.json 로 복사)
 *   python -m ledger export-raw --out ../web/tests/fixtures/raw.json
 * 실행(web 폴더에서): npm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildSnapshot, kstDate, type RawLedger } from "../lib/ledger-core.ts";

const raw = JSON.parse(readFileSync(new URL("./fixtures/raw.json", import.meta.url), "utf-8")) as RawLedger;
const py = JSON.parse(readFileSync(new URL("./fixtures/snapshot.json", import.meta.url), "utf-8"));
const ts = buildSnapshot(raw, { today: py.today, mode: py.mode, keyExpiresOn: py.keyExpiresOn });

test("같은 달 목록", () => {
  assert.deepEqual(ts.months, py.months);
});

test("월 요약(주문금액·정산액·이익·원가 미입력)이 같다", () => {
  for (const month of py.months) assert.deepEqual(ts.summaries[month], py.summaries[month], month);
});

test("상품별 이익이 같다", () => {
  for (const month of py.months) {
    const a = ts.products[month] as any[];
    const b = py.products[month] as any[];
    assert.equal(a.length, b.length, month);
    const byId = new Map(b.map((p) => [p.vendorItemId, p]));
    for (const p of a) {
      const q = byId.get(p.vendorItemId);
      for (const k of ["quantity", "settlement", "cost", "profit", "missingCost", "unitCost"]) {
        assert.equal(p[k], q[k], `${month} ${p.vendorItemId} ${k}`);
      }
      if (p.margin !== null) assert.ok(Math.abs(p.margin - q.margin) < 0.051, `${p.vendorItemId} margin`);
    }
    assert.deepEqual(a.map((p) => p.vendorItemId), b.map((p) => p.vendorItemId), `${month} 순서`);
  }
});

test("하루별 막대가 같다", () => {
  for (const month of py.months) assert.deepEqual(ts.daily[month], py.daily[month], month);
});

test("지급 목록이 같다", () => {
  const key = (p: any) => `${p.date}|${p.status}|${p.amount}|${p.from}|${p.to}`;
  assert.deepEqual(ts.payouts.map(key).sort(), py.payouts.map(key).sort());
});

test("주문 시각이 UTC로 와도(Supabase) 월·하루 집계가 같다", () => {
  const utc = structuredClone(raw);
  for (const o of utc.orders) o.ordered_at = new Date(Date.parse(o.ordered_at)).toISOString();
  const again = buildSnapshot(utc, { today: py.today, mode: py.mode, keyExpiresOn: py.keyExpiresOn });
  assert.deepEqual(again.summaries, ts.summaries);
  assert.deepEqual(again.daily, ts.daily);
});

test("Supabase가 돌려주는 UTC 시각도 한국 날짜로 바꾼다", () => {
  assert.equal(kstDate("2026-11-25T16:30:00+00:00"), "2026-11-26");
  assert.equal(kstDate("2026-11-26T01:30:00+09:00"), "2026-11-26");
  assert.equal(kstDate("2026-11-26"), "2026-11-26");
});
