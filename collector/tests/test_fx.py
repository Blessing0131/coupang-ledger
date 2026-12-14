"""위안 → 원 시장 환율 수집. 인터넷은 쓰지 않고 응답을 흉내 낸다."""

from __future__ import annotations

import json
import tempfile
import unittest
import urllib.error
from datetime import date
from pathlib import Path
from unittest.mock import patch

from ledger.alerts import MemoryNotifier
from ledger.config import Config
from ledger.fx import FX_HOST, collect_fx, mock_rates, parse_rates, range_url
from ledger.jobs import push_fx_safely, run_collection, sync_with_supabase
from ledger.runner import RunResult
from ledger.mock_coupang import MockCoupangClient
from ledger.store import Store
from ledger.supabase_sync import SupabaseError, SupabaseSync
from ledger.tools import purge_mock

TODAY = date(2026, 12, 13)   # 일요일


def fresh_store() -> Store:
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    return Store(tmp.name)


def frankfurter(rates: dict[str, float]):
    """Frankfurter 기간 응답을 돌려주는 가짜 연결. 받은 주소를 기록한다."""
    calls = []

    def opener(url: str, timeout: float) -> bytes:
        calls.append(url)
        return json.dumps({"amount": 1.0, "base": "CNY", "start_date": min(rates), "end_date": max(rates),
                           "rates": {day: {"KRW": value} for day, value in rates.items()}}).encode()

    opener.calls = calls
    return opener


def stored(store: Store) -> dict[str, tuple[float, str, int]]:
    return {r["day"]: (r["krw_per_cny"], r["provider"], r["pending_upload"])
            for r in store.conn.execute("SELECT * FROM fx_daily ORDER BY day")}


class ParseTest(unittest.TestCase):
    def test_range_and_latest_shapes_and_strange_values(self):
        self.assertEqual(parse_rates({"rates": {"2026-12-10": {"KRW": 196.12346}, "2026-12-11": {"KRW": "x"},
                                                "oops": {"KRW": 190}, "2026-12-12": {"KRW": 5}}}),
                         {"2026-12-10": 196.1235})
        self.assertEqual(parse_rates({"date": "2026-12-11", "base": "CNY", "rates": {"KRW": 197.5}}), {"2026-12-11": 197.5})

    def test_url_is_read_only_range_query_on_the_documented_host(self):
        self.assertEqual(range_url(date(2026, 11, 13), TODAY),
                         f"{FX_HOST}/v1/2026-11-13..2026-12-13?base=CNY&symbols=KRW")
        self.assertTrue(FX_HOST.startswith("https://"))

    def test_mock_rates_are_deterministic_weekdays_between_190_and_200(self):
        rates = mock_rates(date(2026, 11, 1), date(2026, 11, 30))
        self.assertEqual(rates, mock_rates(date(2026, 11, 1), date(2026, 11, 30)))
        self.assertTrue(all(190 <= v < 200 for v in rates.values()))
        self.assertEqual(len(rates), 21)   # 2026년 11월 평일
        self.assertNotIn("2026-11-01", rates)   # 일요일


class CollectTest(unittest.TestCase):
    def test_first_run_backfills_30_days_then_only_recent_days(self):
        store = fresh_store()
        first = frankfurter({"2026-12-10": 196.1, "2026-12-11": 196.5})
        self.assertEqual(collect_fx(store, TODAY, "live", first), (2, None))
        self.assertIn("/v1/2026-11-13..2026-12-13", first.calls[0])
        later = frankfurter({"2026-12-11": 196.5, "2026-12-14": 197.0})
        collect_fx(store, date(2026, 12, 14), "live", later)
        self.assertIn("/v1/2026-12-06..2026-12-14", later.calls[0])
        self.assertEqual(stored(store)["2026-12-14"], (197.0, "frankfurter", 1))

    def test_site_down_is_logged_not_raised(self):
        store = fresh_store()

        def down(url, timeout):
            raise urllib.error.URLError("blocked")

        saved, error = collect_fx(store, TODAY, "live", down)
        self.assertEqual(saved, 0)
        self.assertIn("연결하지 못했어요", error)
        self.assertEqual(store.get_state("last_fx_error"), error)
        self.assertEqual(stored(store), {})

        def broken(url, timeout):
            return b"<html>maintenance</html>"

        self.assertEqual(collect_fx(store, TODAY, "live", broken)[0], 0)

    def test_mock_mode_never_uses_the_internet(self):
        store = fresh_store()

        def forbidden(url, timeout):
            raise AssertionError("연습 모드는 인터넷을 쓰지 않음")

        saved, error = collect_fx(store, TODAY, "mock", forbidden)
        self.assertIsNone(error)
        self.assertGreater(saved, 15)
        self.assertTrue(all(p == "mock" for _, p, _ in stored(store).values()))

    def test_scheduled_run_keeps_going_when_fx_site_is_down(self):
        with tempfile.TemporaryDirectory() as folder:
            cfg = Config(db_path=str(Path(folder) / "ledger.sqlite3"), snapshot_path=str(Path(folder) / "s.json"))
            with patch("ledger.fx._urlopen", side_effect=urllib.error.URLError("blocked")), \
                    patch("ledger.jobs.current_public_ip", return_value=None):
                result = run_collection(cfg, MemoryNotifier(), client=MockCoupangClient(anchor=TODAY), mode="live",
                                        today=TODAY)
            self.assertEqual(result.status, "success")


class OncePerDayTest(unittest.TestCase):
    def test_site_is_asked_once_a_day_and_retried_after_a_failure(self):
        store = fresh_store()

        def down(url, timeout):
            raise urllib.error.URLError("blocked")

        collect_fx(store, TODAY, "live", down)
        ok = frankfurter({"2026-12-11": 196.5})
        self.assertEqual(collect_fx(store, TODAY, "live", ok), (1, None), "실패한 날은 다음 수집 때 다시 물음")

        def forbidden(url, timeout):
            raise AssertionError("같은 날 두 번 묻지 않음")

        self.assertEqual(collect_fx(store, TODAY, "live", forbidden), (0, None))
        self.assertEqual(collect_fx(store, date(2026, 12, 14), "live", frankfurter({"2026-12-14": 197.0}))[0], 1)


class PushTest(unittest.TestCase):
    def test_fx_upload_error_does_not_block_the_rest_of_the_sync(self):
        store = fresh_store()
        collect_fx(store, TODAY, "mock")
        calls = []

        def rest(method, path, params, body, headers):
            calls.append((method, path))
            if path == "fx_daily":
                raise SupabaseError("Supabase 500: boom")
            return []

        self.assertEqual(push_fx_safely(SupabaseSync(rest), store), 0)
        self.assertIn("올리지 못했어요", store.get_state("last_fx_error"))
        with tempfile.TemporaryDirectory() as folder:
            cfg = Config(db_path=str(Path(folder) / "x.sqlite3"), supabase_url="https://example.invalid",
                         supabase_secret_key="k")
            with patch("ledger.jobs.supabase", return_value=SupabaseSync(rest)):
                error = sync_with_supabase(cfg, store, RunResult("r", "success", started_at="2026-12-13T10:00:00+09:00"),
                                           "mock", MemoryNotifier())
        self.assertIsNone(error)
        self.assertIsNotNone(store.get_state("supabase_pushed"), "환율 실패와 상관없이 올리기 완료를 기록")
        self.assertIn(("GET", "product_costs"), calls, "원가 내려받기도 계속")

    def test_market_rows_upload_once_and_never_as_manual(self):
        store = fresh_store()
        collect_fx(store, TODAY, "live", frankfurter({"2026-12-10": 196.1, "2026-12-11": 196.5}))
        sent = []

        def rest(method, path, params, body, headers):
            sent.append((method, path, params["on_conflict"], body))

        sync = SupabaseSync(rest)
        self.assertEqual(sync.push_fx(store), 2)
        self.assertEqual(sent[0][:3], ("POST", "fx_daily", "day,source"))
        self.assertEqual({row["source"] for row in sent[0][3]}, {"market"})
        self.assertEqual(sync.push_fx(store), 0, "바뀐 날이 없으면 다시 올리지 않음")
        collect_fx(store, date(2026, 12, 14), "live", frankfurter({"2026-12-10": 196.1, "2026-12-11": 196.9}))
        self.assertEqual(sync.push_fx(store), 1, "값이 바뀐 날만 다시 올림")

    def test_server_without_the_table_is_skipped_and_retried_later(self):
        store = fresh_store()
        collect_fx(store, TODAY, "mock")

        def missing(method, path, params, body, headers):
            raise SupabaseError('Supabase 404: {"code":"PGRST205"}')

        self.assertEqual(SupabaseSync(missing).push_fx(store), 0)
        self.assertTrue(all(pending for *_, pending in stored(store).values()))

        def other(method, path, params, body, headers):
            raise SupabaseError("Supabase 500: boom")

        with self.assertRaises(SupabaseError):
            SupabaseSync(other).push_fx(store)

    def test_purge_removes_practice_rates_only(self):
        store = fresh_store()
        collect_fx(store, TODAY, "mock")
        store.record_fx({"2026-12-11": 196.5}, "frankfurter", "2026-12-13T00:00:00+09:00")
        deleted = []

        def rest(method, path, params, body, headers):
            if method == "DELETE":
                deleted.append((path, params))

        purge_mock(store, SupabaseSync(rest))
        self.assertEqual(stored(store), {"2026-12-11": (196.5, "frankfurter", 1)})
        self.assertIn(("fx_daily", {"provider": "eq.mock"}), deleted)


if __name__ == "__main__":
    unittest.main()
