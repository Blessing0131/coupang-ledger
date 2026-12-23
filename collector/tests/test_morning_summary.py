"""아침 요약(하루 요약)과 supabase-check 표 목록. 인터넷·Supabase 는 가짜로 대신한다."""

from __future__ import annotations

import tempfile
import unittest
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from ledger.alerts import MemoryNotifier, Notifier
from ledger.config import Config, load_config, parse_summary_hour
from ledger.jobs import run_collection
from ledger.mock_coupang import MockCoupangClient
from ledger.runner import run_sync
from ledger.status import evaluate
from ledger.store import Store
from ledger.summary import build_summary, order_stats, send_morning_summary
from ledger.supabase_sync import SupabaseError, SupabaseSync
from ledger.timeutil import KST
from ledger.tools import SQL_TABLES, check_supabase_tables
from test_supabase_sync import FakeRest

TODAY = date(2026, 12, 13)
YESTERDAY = (TODAY - timedelta(days=1)).isoformat()
NINE = datetime(2026, 12, 13, 9, 0, tzinfo=KST)
SEVEN = datetime(2026, 12, 13, 7, 0, tzinfo=KST)
HOOK = "https://discord.example.invalid/hook"


def cfg(folder: str = "", **kwargs) -> Config:
    base = dict(discord_webhook=HOOK)
    if folder:
        base.update(db_path=str(Path(folder) / "ledger.sqlite3"), snapshot_path=str(Path(folder) / "s.json"))
    return Config(**{**base, **kwargs})


def loaded_store(mode: str = "mock") -> Store:
    tmp = tempfile.NamedTemporaryFile(suffix=".sqlite3", delete=False)
    tmp.close()
    store = Store(tmp.name)
    result = run_sync(Config(), MockCoupangClient(anchor=TODAY), store, MemoryNotifier(), today=TODAY, mode="mock")
    assert result.status == "success"
    return store


class ReportsRest(FakeRest):
    """daily_reports 를 읽을 수 있는 가짜 서버."""

    def __init__(self, reports: list[tuple[str, str]] | None, missing: bool = False) -> None:
        super().__init__()
        self.missing = missing
        for day, source in reports or []:
            self.tables.setdefault("daily_reports", {})[(day, source)] = {"report_date": day, "source": source}

    def __call__(self, method, path, params, body, headers):
        if self.missing and path == "daily_reports":
            raise SupabaseError('Supabase 404: {"code":"PGRST205"}')
        return super().__call__(method, path, params, body, headers)


class ContentTest(unittest.TestCase):
    def setUp(self):
        self.store = loaded_store()
        self.addCleanup(self.store.close)

    def test_yesterday_orders_split_by_channel_and_no_buyer_data(self):
        today = date(2026, 12, 12)   # 연습 자료에서 11일(금)에 판매자배송·로켓그로스 주문이 모두 있다
        stats = order_stats(self.store, today - timedelta(days=15), "mock")
        day = stats["2026-12-11"]
        self.assertGreater(day["seller"]["orders"], 0)
        self.assertGreater(day["growth"]["orders"], 0)
        title, text = build_summary(cfg(), self.store, today, "mock", NINE, None)
        self.assertTrue(title.startswith("[연습] 어제(12/11 금)"))
        total = day["seller"]["orders"] + day["growth"]["orders"]
        self.assertIn(f"합계 {total:,}건 · {day['seller']['amount'] + day['growth']['amount']:,}원", text)
        self.assertIn(f"판매자배송 주문 {day['seller']['orders']:,}건 · {day['seller']['amount']:,}원", text)
        self.assertIn(f"로켓그로스 주문 {day['growth']['orders']:,}건 · {day['growth']['amount']:,}원", text)
        self.assertNotIn("Wing", text, "서버를 읽지 못하면 Wing·광고비 줄은 뺀다")

    def test_attention_lines_mirror_web_checks(self):
        sold = sorted(order_stats(self.store, TODAY - timedelta(days=15), "mock"))
        sold_recent = [d for d in sold if (TODAY - timedelta(days=14)).isoformat() <= d <= YESTERDAY]
        self.assertGreaterEqual(len(sold_recent), 3)
        wing_day, ads_day = sold_recent[-1], sold_recent[-2]
        reports = [(wing_day, "wing_products"), (ads_day, "ads_pa"), (wing_day, "ads_archive")]
        sync = SupabaseSync(ReportsRest(reports))
        notifier = MemoryNotifier()
        self.assertTrue(send_morning_summary(cfg(web_url="https://ledger.example.invalid"), self.store, notifier,
                                             today=TODAY, mode="mock", now=NINE, sync=sync))
        text = notifier.sent[0]
        self.assertIn("입력이 필요해요", text)
        self.assertIn(f"Wing 판매 파일이 없는 날 {len(sold_recent) - 1}일", text)
        self.assertIn(f"광고비 자료가 없는 날 {14 - 2}일", text)   # 14일 중 ads_pa 한 날과 ads_archive 한 날이 채움
        self.assertIn(" 외 ", text, "세 날까지만 보여 주고 나머지는 '외 n일'")
        self.assertIn("장부: https://ledger.example.invalid", text)

    def test_nothing_missing_says_so(self):
        days = [(TODAY - timedelta(days=i)).isoformat() for i in range(1, 15)]
        reports = [(d, "wing_products") for d in days] + [(d, "ads_nca") for d in days]
        title, text = build_summary(cfg(), self.store, TODAY, "mock", NINE, [{"report_date": d, "source": s} for d, s in reports])
        self.assertIn("입력이 필요한 것은 없어요.", text)

    def test_key_expiry_fx_failure_and_run_failures(self):
        live = Config(discord_webhook=HOOK, key_issued_at=TODAY - timedelta(days=175))
        self.store.set_state("last_fx_error", "시장 환율 사이트에 연결하지 못했어요.", NINE.isoformat())
        self.store.start_run("f1", "live", (NINE - timedelta(hours=3)).isoformat(), YESTERDAY, YESTERDAY)
        self.store.finish_run("f1", NINE.isoformat(), "failed", error="인증 실패")
        # 연습 모드에서는 키 만료·환율 줄을 보여 주지 않는다
        _, mock_text = build_summary(live, self.store, TODAY, "mock", NINE, None)
        self.assertNotIn("API 키", mock_text)
        self.assertNotIn("환율", mock_text)
        _, text = build_summary(live, self.store, TODAY, "live", NINE, None)
        self.assertIn("5일 뒤 만료돼요(D-5)", text)
        self.assertIn("오늘 환율을 가져오지 못했어요", text)
        self.assertIn("수집이 1번 실패했어요", text)
        self.assertNotIn("[연습]", text)

    def test_no_orders_yesterday(self):
        _, text = build_summary(cfg(), self.store, date(2027, 6, 1), "mock", NINE, None)
        self.assertIn("어제는 들어온 주문이 없어요.", text)


class SchedulingTest(unittest.TestCase):
    def setUp(self):
        self.store = loaded_store()
        self.addCleanup(self.store.close)

    def send(self, config=None, now=NINE, notifier=None, today=TODAY):
        notifier = notifier or MemoryNotifier()
        sent = send_morning_summary(config or cfg(), self.store, notifier, today=today, mode="mock", now=now)
        return sent, notifier

    def test_hour_gating_and_once_per_day(self):
        sent, notifier = self.send(now=SEVEN)
        self.assertFalse(sent)
        self.assertEqual(notifier.sent, [])
        sent, notifier = self.send(now=NINE)
        self.assertTrue(sent)
        self.assertEqual(self.store.get_state("last_summary_on"), TODAY.isoformat())
        sent, again = self.send(now=NINE.replace(hour=10))
        self.assertFalse(sent)
        self.assertEqual(again.sent, [])
        sent, _ = self.send(now=NINE + timedelta(days=1), today=TODAY + timedelta(days=1))
        self.assertTrue(sent, "다음 날은 다시 보낸다")

    def test_custom_hour(self):
        self.assertFalse(self.send(cfg(morning_summary_hour=10))[0])
        self.assertTrue(self.send(cfg(morning_summary_hour=9))[0])

    def test_off_without_notifier_or_when_disabled(self):
        self.assertFalse(self.send(Config())[0], "알림 설정이 없으면 보내지 않는다")
        self.assertFalse(self.send(cfg(morning_summary_hour=None))[0])
        only_token = Config(telegram_bot_token="t")
        self.assertFalse(only_token.alert_configured)
        self.assertTrue(Config(telegram_bot_token="t", telegram_chat_id="1").morning_summary_enabled)

    def test_hour_setting_parsing(self):
        self.assertEqual([parse_summary_hour(v) for v in ("", "8", "07", "off", "끔", "24", "abc", "0")],
                         [8, 8, 7, None, None, 8, 8, 0])
        folder = Path(tempfile.mkdtemp())
        (folder / ".env").write_text("ALERT_DISCORD_WEBHOOK=x\nMORNING_SUMMARY_HOUR=off\n", encoding="utf-8")
        self.assertFalse(load_config(folder / ".env").morning_summary_enabled)

    def test_failed_send_is_retried_but_not_forever(self):
        class Down(MemoryNotifier):
            def send_summary(self, title, message):
                return False

        for _ in range(5):
            sent, _ = self.send(notifier=Down())
            self.assertFalse(sent)
        self.assertIsNone(self.store.get_state("last_summary_on"))
        self.assertIn("보내지 못했어요", self.store.get_state("last_summary_error"))
        self.assertTrue(self.store.get_state("summary_attempts").endswith(":3"))
        self.assertTrue(self.send(now=NINE + timedelta(days=1), today=TODAY + timedelta(days=1))[0])
        self.assertEqual(self.store.get_state("last_summary_error"), "")

    def test_summary_errors_never_escape(self):
        class Boom(MemoryNotifier):
            def send_summary(self, title, message):
                raise RuntimeError("boom")

        sent, _ = self.send(notifier=Boom())
        self.assertFalse(sent)
        self.assertEqual(self.store.get_state("last_summary_error"), "boom")

    def test_supabase_down_or_table_missing_skips_lines_only(self):
        for rest in (ReportsRest(None, missing=True),):
            notifier = MemoryNotifier()
            self.assertTrue(send_morning_summary(cfg(), self.store, notifier, today=TODAY, mode="mock", now=NINE,
                                                 sync=SupabaseSync(rest)))
            self.assertNotIn("Wing", notifier.sent[0])
            self.assertIn("어제", notifier.sent[0])
            self.store.set_state("last_summary_on", "", NINE.isoformat())

    def test_real_notifier_posts_to_configured_channels_only(self):
        posted = []
        notifier = Notifier(Config(discord_webhook=HOOK))
        with patch.object(Notifier, "_post_json", staticmethod(lambda url, payload: posted.append((url, payload)) or True)):
            self.assertTrue(notifier.send_summary("제목", "본문"))
        self.assertEqual([url for url, _ in posted], [HOOK])
        self.assertEqual(posted[0][1]["content"], "[쿠팡 장부] 제목\n본문")
        with patch.object(Notifier, "_post_json", staticmethod(lambda url, payload: False)):
            self.assertFalse(notifier.send_summary("제목", "본문"))


class RunCollectionTest(unittest.TestCase):
    def run_it(self, folder, notifier=None, now=NINE, config=None):
        with patch("ledger.fx._urlopen", side_effect=OSError("blocked")), patch("ledger.jobs.current_public_ip", return_value=None):
            return run_collection(config or cfg(folder), notifier or MemoryNotifier(),
                                  client=MockCoupangClient(anchor=TODAY), mode="mock", today=TODAY, now=now)

    def test_sent_after_a_successful_run_once_a_day(self):
        with tempfile.TemporaryDirectory() as folder:
            notifier = MemoryNotifier()
            self.assertEqual(self.run_it(folder, notifier, SEVEN).status, "success")
            self.assertEqual(notifier.sent, [])
            self.run_it(folder, notifier, NINE)
            self.run_it(folder, notifier, NINE.replace(hour=11))
            summaries = [m for m in notifier.sent if "요약" in m]
            self.assertEqual(len(summaries), 1)
            self.assertIn("[연습]", summaries[0])

    def test_summary_failure_does_not_fail_the_run(self):
        with tempfile.TemporaryDirectory() as folder, \
                patch("ledger.summary.build_summary", side_effect=RuntimeError("뜻밖의 오류")):
            result = self.run_it(folder)
            self.assertEqual(result.status, "success")
            with closing(Store(str(Path(folder) / "ledger.sqlite3"))) as store:
                self.assertEqual(store.get_state("last_summary_error"), "뜻밖의 오류")
                self.assertIsNone(store.get_state("last_summary_on"))

    def test_tray_style_quiet_notifier_still_delivers_the_summary(self):
        class AppNotifier(Notifier):   # app.py 의 AppNotifier 와 같다: 실패 알림은 로그에만 남긴다
            def send(self, title, message):
                print(f"[알림] {title}: {message}")

        posted = []
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(Notifier, "_post_json", staticmethod(lambda url, payload: posted.append(payload) or True)):
            config = cfg(folder)
            self.run_it(folder, AppNotifier(config), NINE, config)
        self.assertEqual(len(posted), 1)
        self.assertIn("요약", posted[0]["content"])

    def test_status_tips_show_fx_error_and_summary_state(self):
        store = loaded_store()
        self.addCleanup(store.close)
        store.set_state("last_fx_error", "시장 환율 사이트에 연결하지 못했어요.", NINE.isoformat())
        live = cfg(mode="live", vendor_id="A", access_key="a", secret_key="b")
        text = "\n".join(evaluate(store, live, NINE).tips)
        self.assertIn("시장 환율 사이트에 연결하지 못했어요.", text)
        self.assertIn("8시 이후 첫 수집", text)
        store.set_state("last_summary_error", "알림을 보내지 못했어요.", NINE.isoformat())
        self.assertIn("아침 요약을 보내지 못했어요", "\n".join(evaluate(store, live, NINE).tips))


class SupabaseCheckTest(unittest.TestCase):
    NEWER = ("option_fee_rates", "option_cost_rules", "fx_daily", "rg_inventory", "rg_settlement_lines",
             "rg_settlement_uploads", "recurring_expenses", "daily_reports", "namhae_product_links",
             "namhae_status_rules", "namhae_purchase_lines")

    def test_lists_every_table_the_web_needs(self):
        listed = {t for _, tables in SQL_TABLES for t in tables}
        self.assertTrue(set(self.NEWER) <= listed)
        files = [f for f, _ in SQL_TABLES]
        self.assertEqual(files, ["schema.sql", "daily_reports.sql", "inventory.sql", "selling_costs.sql",
                                 "cost_basis.sql", "daily_reports_ads_products.sql", "rg_settlement.sql",
                                 "recurring_expenses.sql", "namhae_stock.sql"])

    def test_sql_order_matches_readme_demo_and_update_guide(self):
        import re
        from pathlib import Path
        root = Path(__file__).resolve().parents[2]
        files = [f for f, _ in SQL_TABLES]
        demo = (root / "web" / "demo" / "db.ts").read_text(encoding="utf-8")
        block = demo[demo.index("DEMO_SQL_FILES = ["):demo.index("];", demo.index("DEMO_SQL_FILES = ["))]
        self.assertEqual(re.findall(r'"([\w_]+\.sql)"', block), files, "web/demo/db.ts")
        for doc in ("README.md", "docs/UPDATE_GUIDE.md"):
            text = (root / doc).read_text(encoding="utf-8")
            numbered = re.findall(r"^\d+\. \[([\w_]+\.sql)\]", text, flags=re.M)
            self.assertEqual(numbered[:len(files)], files, doc)

    def test_all_present(self):
        ok, lines = check_supabase_tables(SupabaseSync(FakeRest()))
        self.assertTrue(ok)
        self.assertIn("필요한 표가 모두 있어요", lines[-1])

    def test_missing_tables_name_the_sql_file(self):
        absent = {"fx_daily", "sku_unit_costs", "recurring_expenses", "rg_settlement_lines", "rg_settlement_uploads"}

        def transport(method, path, params, body, headers):
            if path in absent:
                raise SupabaseError('Supabase 404: {"code":"PGRST205","message":"Could not find the table"}')
            return []

        ok, lines = check_supabase_tables(SupabaseSync(transport))
        text = "\n".join(lines)
        self.assertFalse(ok)
        self.assertIn("없음 fx_daily -> supabase/cost_basis.sql 실행", text)
        self.assertIn("없음 recurring_expenses -> supabase/recurring_expenses.sql 실행", text)
        self.assertIn("없음 rg_settlement_lines -> supabase/rg_settlement.sql 실행", text)
        self.assertIn("  OK   option_fee_rates", text)
        tail = lines[lines.index(next(l for l in lines if "순서대로" in l)) + 1:]
        self.assertEqual(tail, ["  - supabase/cost_basis.sql", "  - supabase/rg_settlement.sql",
                                "  - supabase/recurring_expenses.sql"])

    def test_other_errors_are_not_called_missing_tables(self):
        def transport(method, path, params, body, headers):
            raise SupabaseError("Supabase 401: invalid key")

        ok, lines = check_supabase_tables(SupabaseSync(transport))
        self.assertFalse(ok)
        self.assertTrue(any("실패 orders" in l for l in lines))
        self.assertFalse(any("없음" in l for l in lines))


if __name__ == "__main__":
    unittest.main()
