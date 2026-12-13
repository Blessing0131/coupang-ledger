"""로켓그로스(쿠팡 창고 출고) 주문·재고 수집."""

from __future__ import annotations

import tempfile
import unittest
import urllib.request
from datetime import date, timedelta
from urllib.parse import parse_qs, urlparse

from ledger import fetch
from ledger.alerts import MemoryNotifier
from ledger.config import Config
from ledger.coupang_client import AuthError, CoupangClient
from ledger.mock_coupang import MockCoupangClient
from ledger.normalize import rg_inventory_row, rocket_growth_order_rows
from ledger.runner import run_sync
from ledger.store import Store
from ledger.supabase_sync import SupabaseError, SupabaseSync

TODAY = date(2026, 12, 1)
_TMP = tempfile.mkdtemp()

# 쿠팡 문서의 응답 예시 그대로
DOC_ORDER = {
    "vendorId": "A00123456",
    "orderId": 70000000001,
    "paidAt": 1746093162000,
    "orderItems": [{"vendorItemId": 0, "productName": "Nike running shoe size 8",
                    "salesQuantity": 2, "unitSalesPrice": "24900", "currency": "KRW"}],
}
DOC_STOCK = {"vendorId": "A00123456", "vendorItemId": 70000000000, "externalSkuId": 10012345,
             "inventoryDetails": {"totalOrderableQuantity": 10},
             "salesCountMap": {"SALES_COUNT_LAST_THIRTY_DAYS": 15}}


def fresh_store() -> Store:
    tmp = tempfile.NamedTemporaryFile(suffix=".sqlite3", delete=False)
    tmp.close()
    return Store(tmp.name)


def config() -> Config:
    return Config(refetch_days=14, initial_backfill_days=90, db_path=f"{_TMP}/ledger.sqlite3")


def capture_url(call):
    seen = {}

    def fake_urlopen(request, timeout):
        seen["url"] = request.full_url
        raise SystemExit

    original = urllib.request.urlopen
    urllib.request.urlopen = fake_urlopen
    try:
        call()
    except SystemExit:
        pass
    finally:
        urllib.request.urlopen = original
    return urlparse(seen["url"])


class ClientTest(unittest.TestCase):
    def test_order_request_uses_paid_dates_in_yyyymmdd(self):
        url = capture_url(lambda: CoupangClient("A0012", "ak", "sk").list_rocket_growth_orders(
            date(2026, 11, 1), date(2026, 11, 28)))
        self.assertEqual(url.path, "/v2/providers/rg_open_api/apis/api/v1/vendors/A0012/rg/orders")
        query = parse_qs(url.query)
        self.assertEqual(query["paidDateFrom"], ["20261101"])
        self.assertEqual(query["paidDateTo"], ["20261128"])
        self.assertNotIn("nextToken", query)

    def test_inventory_request_path(self):
        url = capture_url(lambda: CoupangClient("A0012", "ak", "sk").list_rg_inventory("abc"))
        self.assertEqual(url.path, "/v2/providers/rg_open_api/apis/api/v1/vendors/A0012/rg/inventory/summaries")
        self.assertEqual(parse_qs(url.query)["nextToken"], ["abc"])


class NormalizeTest(unittest.TestCase):
    def test_doc_order_becomes_order_rows(self):
        row = rocket_growth_order_rows(DOC_ORDER, "t")[0]
        self.assertEqual(row["order_item_key"], "rg:70000000001:0")
        self.assertEqual(row["source"], "rocket_growth_api")
        self.assertEqual(rocket_growth_order_rows(DOC_ORDER, "t", "mock_rocket_growth")[0]["source"], "mock_rocket_growth")
        self.assertEqual(row["quantity"], 2)
        self.assertEqual(row["order_amount"], 49800)
        self.assertEqual(row["ordered_at"], "2025-05-01T18:52:42+09:00")   # 1746093162000 ms

    def test_sales_price_fallback_and_paid_at_string(self):
        item = {"vendorItemId": 5, "productName": "양말", "salesQuantity": 3, "salesPrice": 3300, "currency": "KRW"}
        record = {"orderId": 9100000003, "paidAt": "1796090400000", "orderItems": [item]}
        row = rocket_growth_order_rows(record, "t")[0]
        self.assertEqual((row["order_amount"], row["quantity"]), (9900, 3))
        self.assertEqual(row["ordered_at"][:10], "2026-12-01")
        # unitSalesPrice 가 있으면 그 값이 우선
        both = {**item, "unitSalesPrice": "3000"}
        self.assertEqual(rocket_growth_order_rows({**record, "orderItems": [both]}, "t")[0]["order_amount"], 9000)
        for bad in ("1796090400000.5", "", True, 1796090400000.0, "abc"):
            with self.assertRaises(ValueError):
                rocket_growth_order_rows({**record, "paidAt": bad}, "t")

    def test_doc_stock_row(self):
        row = rg_inventory_row(DOC_STOCK, "api", "t")
        self.assertEqual((row["vendor_item_id"], row["orderable_quantity"], row["sales_last_30_days"]),
                         ("70000000000", 10, 15))


class FetchTest(unittest.TestCase):
    def test_order_requests_stay_within_30_days(self):
        client = MockCoupangClient(anchor=TODAY)
        ranges = []
        original = client.list_rocket_growth_orders

        def spy(day_from, day_to, token=None):
            ranges.append((day_from, day_to))
            return original(day_from, day_to, token)

        client.list_rocket_growth_orders = spy
        rows = list(fetch.iter_rocket_growth_orders(client, TODAY - timedelta(days=90), TODAY))
        self.assertTrue(rows)
        self.assertGreater(len(ranges), 3)
        for start, end in ranges:
            self.assertLessEqual((end - start).days, 30)


class NoGrowthAccess(MockCoupangClient):
    """로켓그로스를 쓰지 않는 판매자: 이 API만 권한 오류."""

    def list_rocket_growth_orders(self, *args, **kwargs):
        raise AuthError("403 인증 실패 - 로켓그로스 권한 없음")

    def list_rg_inventory(self, *args, **kwargs):
        raise AuthError("403 인증 실패 - 로켓그로스 권한 없음")


class RunTest(unittest.TestCase):
    def test_growth_orders_and_stock_are_saved(self):
        store = fresh_store()
        result = run_sync(config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(),
                          today=TODAY, mode="mock")
        self.assertEqual(result.status, "success")
        growth = store.conn.execute("SELECT COUNT(*) FROM orders WHERE source='mock_rocket_growth'").fetchone()[0]
        seller = store.conn.execute("SELECT COUNT(*) FROM orders WHERE source='mock'").fetchone()[0]
        self.assertGreater(growth, 0)
        self.assertGreater(seller, 0)
        self.assertEqual(store.conn.execute("SELECT COUNT(*) FROM rg_inventory").fetchone()[0], 2)
        self.assertEqual(store.get_state("section_problems"), "")

    def test_no_growth_access_keeps_the_rest(self):
        store = fresh_store()
        result = run_sync(config(), NoGrowthAccess(anchor=TODAY), store, MemoryNotifier(),
                          today=TODAY, mode="mock")
        self.assertEqual(result.status, "success", "로켓그로스 권한이 없어도 판매자배송은 저장돼야 한다")
        self.assertGreater(store.conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0], 0)
        self.assertIn("로켓그로스 주문(권한 없음)", store.get_state("section_problems"))


class PushTest(unittest.TestCase):
    def test_missing_server_table_does_not_block_other_uploads(self):
        store = fresh_store()
        run_sync(config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        uploaded = []

        def transport(method, path, params, body, headers):
            if method == "POST" and path == "rg_inventory":
                raise SupabaseError('Supabase 404: {"code":"PGRST205","message":"Could not find the table public.rg_inventory"}')
            if method == "POST":
                uploaded.append(path)
            return []

        counts = SupabaseSync(transport).push(store, None)
        self.assertEqual(counts["rg_inventory"], 0)
        self.assertIn("orders", uploaded)


if __name__ == "__main__":
    unittest.main()
