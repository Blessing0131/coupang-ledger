"""마무리 점검: 있으면 좋은 부분의 일시 오류는 수집 전체를 실패로 두지 않고, 연습→실제 전환은 사용자가 넣은 비용을 지우지 않는다."""

from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

from ledger.alerts import MemoryNotifier
from ledger.config import Config
from ledger.coupang_client import RateLimitedError, TransientError
from ledger.jobs import push_fee_rates_safely, sync_with_supabase
from ledger.mock_coupang import MockCoupangClient
from ledger.runner import RunResult, run_sync
from ledger.status import evaluate
from ledger.store import Store
from ledger.supabase_sync import SupabaseError, SupabaseSync
from ledger.timeutil import KST
from ledger.tools import purge_mock
from test_app_logic import DeletingFakeRest

TODAY = date(2026, 11, 20)


def fresh_store() -> Store:
    tmp = tempfile.NamedTemporaryFile(suffix=".sqlite3", delete=False)
    tmp.close()
    return Store(tmp.name)


class BusyGrowthStock(MockCoupangClient):
    """로켓그로스 재고 API만 쿠팡 쪽 일시 오류(5xx)."""

    def list_rg_inventory(self, *args, **kwargs):
        raise TransientError("HTTP 503")


class LimitedGrowthStock(MockCoupangClient):
    def list_rg_inventory(self, *args, **kwargs):
        raise RateLimitedError("HTTP 429", retry_after=None)


class BusyOrders(MockCoupangClient):
    def list_ordersheets(self, *args, **kwargs):
        raise TransientError("HTTP 502")


class OptionalSectionTest(unittest.TestCase):
    def run_with(self, client):
        self.store = fresh_store()
        self.addCleanup(self.store.close)
        folder = tempfile.mkdtemp()
        self.cfg = Config(db_path=str(Path(folder) / "ledger.sqlite3"), refetch_days=14, initial_backfill_days=30)
        return run_sync(self.cfg, client, self.store, MemoryNotifier(), today=TODAY, mode="mock")

    def test_growth_stock_5xx_keeps_orders_and_records_problem(self):
        if not hasattr(MockCoupangClient, "list_rg_inventory"):
            self.skipTest("가짜 쿠팡에 로켓그로스 재고가 없음")
        for client in (BusyGrowthStock(anchor=TODAY), LimitedGrowthStock(anchor=TODAY)):
            result = self.run_with(client)
            self.assertEqual(result.status, "success")
            self.assertGreater(self.store.conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0], 0, "주문은 되돌리지 않음")
            self.assertEqual(self.store.get_state("section_problems"), "로켓그로스 재고(쿠팡 일시 오류)")
            self.assertIsNone(self.store.get_state("section_ok:growth_stock"), "다음 수집 때 다시 가져옴")
            status = evaluate(self.store, self.cfg, datetime(2026, 11, 20, 12, tzinfo=KST), today=TODAY)
            self.assertEqual(status.level, "yellow")
            self.assertIn("다음 수집 때 다시", status.detail)
            self.assertNotIn("프로그램을 고쳐야", status.detail)

    def test_core_section_5xx_still_fails_the_run(self):
        result = self.run_with(BusyOrders(anchor=TODAY))
        self.assertEqual(result.status, "failed")
        self.assertEqual(self.store.conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0], 0)


class OptionalUploadTest(unittest.TestCase):
    def setUp(self):
        self.store = fresh_store()
        self.addCleanup(self.store.close)
        first = run_sync(Config(), MockCoupangClient(anchor=TODAY), self.store, MemoryNotifier(), today=TODAY, mode="mock")
        self.started = first.started_at
        self.calls: list[tuple[str, str]] = []

    def rest(self, failing: set[str]):
        def call(method, path, params, body, headers):
            self.calls.append((method, path))
            if path in failing and method == "POST":
                raise SupabaseError("Supabase 503: busy")
            return []
        return call

    def sync(self, failing: set[str]):
        folder = tempfile.mkdtemp()
        cfg = Config(db_path=str(Path(folder) / "x.sqlite3"), supabase_url="https://example.invalid", supabase_secret_key="k")
        with patch("ledger.jobs.supabase", return_value=SupabaseSync(self.rest(failing))):
            return sync_with_supabase(cfg, self.store, RunResult("r", "success", started_at=self.started), "mock", MemoryNotifier())

    def test_fee_rate_push_failure_does_not_block_the_sync(self):
        self.store.conn.execute(
            "INSERT INTO option_fee_rates (vendor_item_id, fee_pct, first_seen, last_seen, source, updated_at) "
            "VALUES ('1', 10.8, '2026-11-01', '2026-11-19', 'mock', 'x')")
        self.store.conn.commit()
        self.assertEqual(push_fee_rates_safely(SupabaseSync(self.rest({"option_fee_rates"})), self.store), 0)
        self.assertIsNone(self.sync({"option_fee_rates"}))
        self.assertIsNotNone(self.store.get_state("supabase_pushed"), "주문 올리기는 완료로 기록")
        self.assertIn(("GET", "product_costs"), self.calls, "원가 내려받기도 계속")
        self.assertIn("수수료율 올리기(장부 서버 오류)", self.store.get_state("section_problems"))
        self.assertEqual(self.store.get_state("last_supabase_error"), "")

    def test_rg_inventory_push_failure_does_not_block_the_sync(self):
        self.store.conn.execute("INSERT OR REPLACE INTO rg_inventory (vendor_item_id, external_sku_id, orderable_quantity, "
                                "sales_last_30_days, source, updated_at) VALUES ('9', '1', 3, 1, 'mock', 'x')")
        self.store.conn.commit()
        self.assertIsNone(self.sync({"rg_inventory"}))
        self.assertIn(("POST", "products"), self.calls, "다른 표는 계속 올림")
        self.assertIn("로켓그로스 재고 올리기(장부 서버 오류)", self.store.get_state("section_problems"))


class PurgeKeepsUserInputTest(unittest.TestCase):
    def test_switching_to_live_keeps_expenses_and_other_user_input(self):
        store, rest = fresh_store(), DeletingFakeRest()
        self.addCleanup(store.close)
        sync = SupabaseSync(rest)
        first = run_sync(Config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        sync.push(store, first.started_at)
        # 장부 화면에서 넣은 비용·매달 나가는 돈·직접 입력 환율(서버)과 내려받은 비용(이 PC)
        rest.tables["expenses"] = {(1,): {"id": 1, "expense_date": "2026-11-05", "category": "보험료", "amount": 128000}}
        rest.tables["recurring_expenses"] = {(1,): {"id": 1, "category": "대출이자", "amount": 412000}}
        rest.tables["fx_daily"] = {("2026-11-19", "manual"): {"day": "2026-11-19", "source": "manual", "provider": None}}
        store.conn.execute("INSERT INTO expenses (id, expense_date, category, amount, memo, created_at) "
                           "VALUES (1, '2026-11-05', '보험료', 128000, NULL, 'x')")
        store.conn.commit()
        purge_mock(store, sync)
        self.assertEqual(len(rest.tables["expenses"]), 1, "서버의 비용은 지우지 않음")
        self.assertEqual(len(rest.tables["recurring_expenses"]), 1)
        self.assertEqual(len(rest.tables["fx_daily"]), 1)
        self.assertEqual(store.conn.execute("SELECT COUNT(*) FROM expenses").fetchone()[0], 1)
        self.assertEqual(rest.tables["orders"], {}, "연습 주문은 지움")


if __name__ == "__main__":
    unittest.main()
