"""쿠팡 매출내역에서 옵션별 판매수수료율을 모으는 기능."""

from __future__ import annotations

import tempfile
import unittest
from datetime import date

from ledger.alerts import MemoryNotifier
from ledger.config import Config
from ledger.mock_coupang import PRODUCTS, MockCoupangClient
from ledger.normalize import fee_rate_rows
from ledger.runner import run_sync
from ledger.store import Store
from ledger.supabase_sync import SupabaseError, SupabaseSync

AT = "2026-12-13T10:00:00+09:00"


def record(sale_type="SALE", items=None, sale_date="2026-12-01"):
    return {"orderId": 1, "saleType": sale_type, "saleDate": sale_date, "recognitionDate": "2026-12-08",
            "items": items if items is not None else [
                {"vendorItemId": 111, "serviceFeeRatio": 10.8},
                {"vendorItemId": 222, "serviceFeeRatio": 7},
            ]}


def fresh_store() -> Store:
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    return Store(tmp.name)


class FeeRateRowsTest(unittest.TestCase):
    def test_sale_items_give_option_fee_rate_on_payment_day(self):
        rows = fee_rate_rows(record(), "api", AT)
        self.assertEqual([(r["vendor_item_id"], r["fee_pct"], r["first_seen"], r["last_seen"]) for r in rows],
                         [("111", 10.8, "2026-12-01", "2026-12-01"), ("222", 7.0, "2026-12-01", "2026-12-01")])

    def test_refunds_and_missing_or_strange_ratios_are_skipped(self):
        self.assertEqual(fee_rate_rows(record("REFUND"), "api", AT), [])
        items = [{"vendorItemId": 1}, {"vendorItemId": 2, "serviceFeeRatio": None},
                 {"vendorItemId": 3, "serviceFeeRatio": True}, {"vendorItemId": 4, "serviceFeeRatio": "10"},
                 {"vendorItemId": 5, "serviceFeeRatio": 120}, {"vendorItemId": 0, "serviceFeeRatio": 0}]
        self.assertEqual([r["vendor_item_id"] for r in fee_rate_rows(record(items=items), "api", AT)], ["0"])

    def test_missing_ratio_is_estimated_from_service_fee_and_sale_amount(self):
        items = [{"vendorItemId": 1, "serviceFee": 1080, "saleAmount": 10000},
                 {"vendorItemId": 2, "serviceFee": 1000, "saleAmount": 30000},
                 {"vendorItemId": 3, "serviceFee": 100, "saleAmount": 0},
                 {"vendorItemId": 4, "serviceFee": "100", "saleAmount": 1000},
                 {"vendorItemId": 5, "serviceFeeRatio": 9.5, "serviceFee": 1, "saleAmount": 1000}]
        rows = fee_rate_rows(record(items=items), "api", AT)
        self.assertEqual([(r["vendor_item_id"], r["fee_pct"]) for r in rows], [("1", 10.8), ("2", 3.3), ("5", 9.5)])

    def test_estimated_ratio_does_not_split_on_rounding(self):
        # 1079/10000 = 10.79%, 1081/10010 = 10.799…% → 둘 다 10.8 로 한 줄
        items = [{"vendorItemId": 1, "serviceFee": 1079, "saleAmount": 10000},
                 {"vendorItemId": 1, "serviceFee": 1081, "saleAmount": 10010}]
        rows = fee_rate_rows(record(items=items), "api", AT)
        self.assertEqual([(r["vendor_item_id"], r["fee_pct"]) for r in rows], [("1", 10.8)])

    def test_store_widens_seen_dates_without_duplicates(self):
        store = fresh_store()
        store.record_fee_rates(fee_rate_rows(record(sale_date="2026-12-05"), "api", AT))
        store.record_fee_rates(fee_rate_rows(record(sale_date="2026-11-20"), "api", AT))
        store.record_fee_rates(fee_rate_rows(record(sale_date="2026-12-09"), "api", AT))
        rows = [dict(r) for r in store.conn.execute(
            "SELECT vendor_item_id, fee_pct, first_seen, last_seen FROM option_fee_rates ORDER BY vendor_item_id")]
        self.assertEqual(rows, [
            {"vendor_item_id": "111", "fee_pct": 10.8, "first_seen": "2026-11-20", "last_seen": "2026-12-09"},
            {"vendor_item_id": "222", "fee_pct": 7.0, "first_seen": "2026-11-20", "last_seen": "2026-12-09"},
        ])


class CollectFeeRatesTest(unittest.TestCase):
    def test_mock_run_records_each_products_fee_rate(self):
        store = fresh_store()
        today = date(2026, 11, 23)
        result = run_sync(Config(), MockCoupangClient(anchor=today), store, MemoryNotifier(), today=today, mode="mock")
        self.assertEqual(result.status, "success")
        seen = {r["vendor_item_id"]: r["fee_pct"] for r in store.conn.execute(
            "SELECT vendor_item_id, fee_pct FROM option_fee_rates WHERE source='mock'")}
        self.assertTrue(seen)
        expected = {p.vendor_item_id: round(p.fee_ratio * 100, 1) for p in PRODUCTS}
        for option, pct in seen.items():
            self.assertEqual(pct, expected[option])


class PushFeeRatesTest(unittest.TestCase):
    def test_old_server_without_the_table_is_skipped(self):
        store = fresh_store()
        store.record_fee_rates(fee_rate_rows(record(), "api", AT))

        def missing_table(method, path, params, body, headers):
            raise SupabaseError('Supabase 404: {"code":"PGRST205"}')

        self.assertEqual(SupabaseSync(missing_table).push_fee_rates(store), 0)

    def test_rates_are_uploaded_by_option_rate_and_source(self):
        store = fresh_store()
        store.record_fee_rates(fee_rate_rows(record(), "api", AT))
        sent = []

        def rest(method, path, params, body, headers):
            sent.append((path, params["on_conflict"], len(body)))

        self.assertEqual(SupabaseSync(rest).push_fee_rates(store), 2)
        self.assertEqual(sent, [("option_fee_rates", "vendor_item_id,fee_pct,source", 2)])


if __name__ == "__main__":
    unittest.main()
