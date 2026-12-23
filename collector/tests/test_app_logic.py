"""트레이 앱의 화면 뒤 동작 테스트: 설정 저장, 상태 판단, 연결 테스트, 연습 데이터 지우기, 문제 해결 정보."""

from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

from ledger.alerts import MemoryNotifier
from ledger.config import Config, load_config
from ledger.coupang_client import AuthError, TransientError
from ledger.envfile import TEMPLATE, update_env
from ledger.mock_coupang import MockCoupangClient
from ledger.runner import run_sync
from ledger.status import evaluate
from ledger.store import Store
from ledger.supabase_sync import SupabaseSync
from ledger.timeutil import KST
from ledger.tools import purge_mock, support_report, test_coupang
from test_supabase_sync import FakeRest

TODAY = date(2026, 11, 26)
NOW = datetime(2026, 11, 26, 15, 0, tzinfo=KST)


def fresh_store() -> Store:
    tmp = tempfile.NamedTemporaryFile(suffix=".sqlite3", delete=False)
    tmp.close()
    return Store(tmp.name)


class DeletingFakeRest(FakeRest):
    """DELETE 도 흉내 낸다(eq / in / gte 조건만)."""

    def __call__(self, method, path, params, body, headers):
        if method != "DELETE":
            return super().__call__(method, path, params, body, headers)
        table = self.tables.setdefault(path, {})
        (col, cond), = params.items()
        op, _, value = cond.partition(".")
        def hit(row):
            if op == "eq":
                return str(row.get(col)) == value
            if op == "in":
                return str(row.get(col)) in value.strip("()").split(",")
            if op == "gte":
                return float(row.get(col, 0)) >= float(value)
            raise AssertionError(op)
        for key in [k for k, r in table.items() if hit(r)]:
            del table[key]
        return None


class EnvFileTest(unittest.TestCase):
    def test_update_keeps_comments_and_other_values(self):
        path = Path(tempfile.mkdtemp()) / ".env"
        path.write_text("# 설명\nLEDGER_MODE=mock\nSUPABASE_URL=https://x.supabase.co\n", encoding="utf-8")
        update_env(path, {"COUPANG_VENDOR_ID": " A00012345 ", "LEDGER_MODE": "live"})
        text = path.read_text(encoding="utf-8")
        self.assertIn("# 설명", text)
        self.assertIn("SUPABASE_URL=https://x.supabase.co", text)
        self.assertIn("LEDGER_MODE=live", text)
        self.assertIn("COUPANG_VENDOR_ID=A00012345", text)
        self.assertEqual(load_config(path).vendor_id, "A00012345")

    def test_newlines_cannot_inject_settings(self):
        path = Path(tempfile.mkdtemp()) / ".env"
        update_env(path, {"HELPER_NAME": "민수\nLEDGER_MODE=live"})
        self.assertEqual(load_config(path).mode, "mock")

    def test_new_file_starts_from_template(self):
        path = Path(tempfile.mkdtemp()) / ".env"
        update_env(path, {"HELPER_NAME": "민수"})
        self.assertIn("COLLECT_EVERY_MINUTES=720", path.read_text(encoding="utf-8"))
        self.assertTrue(TEMPLATE.startswith("#"))


class StatusTest(unittest.TestCase):
    def test_green_after_success(self):
        store = fresh_store()
        run_sync(Config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        status = evaluate(store, Config(), datetime.now(KST), today=TODAY)
        self.assertEqual(status.level, "green")
        self.assertIn("쿠팡 장부", status.tooltip)
        self.assertLessEqual(len(status.tooltip), 120)

    def test_red_with_plain_words_on_auth_failure(self):
        class Broken(MockCoupangClient):
            def list_ordersheets(self, *a, **k):
                raise AuthError("401")
        store = fresh_store()
        cfg = Config(helper_name="민수")
        run_sync(cfg, Broken(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        status = evaluate(store, cfg, NOW, today=TODAY)
        self.assertEqual(status.level, "red")
        self.assertIn("민수", status.detail)
        self.assertIn("연결 테스트", status.detail)

    def test_yellow_when_key_expires_soon_and_red_after(self):
        store = fresh_store()
        run_sync(Config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        live = dict(mode="live", vendor_id="A1", access_key="a", secret_key="s")
        soon = Config(**live, key_issued_at=TODAY - timedelta(days=170))
        self.assertEqual(evaluate(store, soon, datetime.now(KST), today=TODAY).level, "yellow")
        expired = Config(**live, key_issued_at=TODAY - timedelta(days=181))
        self.assertEqual(evaluate(store, expired, datetime.now(KST), today=TODAY).level, "red")

    def test_gray_when_live_without_keys_and_blue_while_running(self):
        store = fresh_store()
        self.assertEqual(evaluate(store, Config(mode="live"), NOW).level, "gray")
        self.assertEqual(evaluate(store, Config(), NOW, running=True).level, "blue")

    def test_yellow_when_no_success_for_hours(self):
        store = fresh_store()
        run_sync(Config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        later = datetime.now(KST) + timedelta(hours=16)
        self.assertEqual(evaluate(store, Config(), later, today=TODAY).level, "yellow")


class ToolsTest(unittest.TestCase):
    def test_connection_test_messages(self):
        class Ok:
            def list_ordersheets(self, *a):
                return {"code": 200, "data": []}
        class Denied:
            def list_ordersheets(self, *a):
                raise AuthError("403")
        class Offline:
            def list_ordersheets(self, *a):
                raise TransientError("연결 실패")
        cfg = Config(vendor_id="A1", access_key="a", secret_key="s")
        self.assertEqual(test_coupang(cfg, Ok())[0], True)
        ok, msg = test_coupang(cfg, Denied())
        self.assertFalse(ok)
        self.assertIn("IP", msg)
        self.assertIn("인터넷", test_coupang(cfg, Offline())[1])
        self.assertIn("모두 입력", test_coupang(Config())[1])

    def test_purge_removes_only_practice_data(self):
        store, rest = fresh_store(), DeletingFakeRest()
        sync = SupabaseSync(rest)
        first = run_sync(Config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
        sync.push(store, first.started_at)
        store.conn.execute(
            "INSERT INTO orders VALUES ('B1:999','B','B1','999','실제 상품','2026-11-26T10:00:00+09:00',"
            "'ACCEPT',1,10000,'api','x')")
        store.conn.commit()
        purge_mock(store, sync)
        left = [r[0] for r in store.conn.execute("SELECT source FROM orders")]
        self.assertEqual(left, ["api"], "실제 데이터는 남는다")
        self.assertEqual(rest.tables["orders"], {}, "서버의 연습 주문은 지워진다")
        self.assertEqual(store.conn.execute("SELECT COUNT(*) FROM sales").fetchone()[0], 0)

    def test_support_report_hides_secrets(self):
        store = fresh_store()
        log = Path(tempfile.mkdtemp()) / "collector.log"
        log.write_text("수집 완료\nSUPABASE_SECRET_KEY=sb_secret_abc\n", encoding="utf-8")
        cfg = Config(vendor_id="A00012345", access_key="AKEY123", secret_key="SKEY456",
                     supabase_secret_key="sb_secret_abc")
        report = support_report(store, cfg, log)
        for secret in ("AKEY123", "SKEY456", "sb_secret_abc", "A00012345"):
            self.assertNotIn(secret, report)
        self.assertIn("수집 완료", report)


if __name__ == "__main__":
    unittest.main()


def test_launch_command_points_to_launcher_script():
    from ledger import paths
    command = paths.launch_command()
    assert command[-1].endswith("ledger_app.pyw")
    assert Path(command[-1]).exists()
