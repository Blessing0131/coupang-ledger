import io
import json
import unittest
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from ledger.alerts import MemoryNotifier
from ledger.config import Config, split_order_numbers
from ledger.jobs import collect_namhae, run_collection
from ledger.namhae_client import NamhaeAuthError, NamhaeClient, NamhaeError
from ledger.runner import RunResult
from ledger.store import Store
from ledger.supabase_sync import SupabaseError, SupabaseSync


ORDER = "26D000301"
OTHER = "26D000302"
PRIVATE = "private-recipient-data"


def response(order_no=ORDER, amount="12,300", payment_status="Y"):
    return {
        "result_code": "0000", "order_no": order_no, "state_nm": "입고완료",
        "payment_inf": [{"payment_mny": amount, "payment_yn": payment_status}],
        "cons_nm_kr": PRIVATE, "cons_addr": PRIVATE, "cons_zip": PRIVATE,
        "chat_inf": [{"chat_cont": PRIVATE}],
        "pro_inf": [
            {"pro_no": "5", "pro_code": "SKU-01", "pro_nm": "상품",
             "pro_state_nm": "입고완료", "shop_order_no": "SHOP-1", "trk_no": PRIVATE},
        ],
    }


def client_for(*bodies):
    opener = Mock()
    opener.open.side_effect = [io.BytesIO(json.dumps(body).encode()) for body in bodies]
    return NamhaeClient("sample-account", "sample-key", opener=opener), opener


class NamhaeClientTest(unittest.TestCase):
    def test_reads_documented_request_and_ignores_private_fields(self):
        client, opener = client_for(response())
        order = client.fetch_order(ORDER)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://www.namhaeunsong.net/Api/External/ApiRcv.asp")
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(request.get_header("Content-type"), "text/plain; charset=utf-8")
        self.assertEqual(json.loads(request.data), {
            "api_code": "EX_301", "mem_id": "sample-account", "mem_api_key": "sample-key", "order_no": ORDER,
        })
        self.assertEqual((order.shipping_amount, order.shipping_payment_status), (12300, "Y"))
        self.assertEqual(order.items, [{"pro_no": "5", "product_code": "SKU-01",
                                        "product_name": "상품", "product_status": "입고완료",
                                        "shop_order_no": "SHOP-1", "quantity": None, "unit_price_cny": None,
                                        "price_from_total": None, "option_text": None, "item_url": None,
                                        "status_changed_at": None}])
        self.assertEqual((order.ordered_on, order.status_changed_at, order.unread_fields), (None, None, []))
        self.assertNotIn(PRIVATE, repr(order))

    def test_unknown_amount_is_distinct_from_zero(self):
        waiting = response()
        waiting["payment_inf"] = []
        free = response(amount=0, payment_status="C")
        free["payment_inf"] = free["payment_inf"][0]
        client, _ = client_for(waiting, free)
        waiting_order = client.fetch_order(ORDER)
        self.assertIsNone(waiting_order.shipping_amount)
        self.assertIsNone(waiting_order.shipping_payment_status)
        self.assertEqual(client.fetch_order(ORDER).shipping_amount, 0)

    def test_errors_do_not_expose_vendor_message_or_request(self):
        client, opener = client_for({"result_code": "9997", "result_msg": PRIVATE},
                                    {"result_code": "9994"}, response(OTHER))
        with self.assertRaisesRegex(NamhaeAuthError, "API 키") as error:
            client.fetch_order(ORDER)
        self.assertNotIn(PRIVATE, str(error.exception))
        with self.assertRaisesRegex(NamhaeError, "찾지 못했어요"):
            client.fetch_order(ORDER)
        with self.assertRaisesRegex(NamhaeError, "요청과 다릅니다"):
            client.fetch_order(ORDER)

        opener.open.side_effect = HTTPError("https://example.test", 403, PRIVATE, None, None)
        with self.assertRaisesRegex(NamhaeAuthError, "연결을 거절") as error:
            client.fetch_order(ORDER)
        self.assertNotIn(PRIVATE, str(error.exception))

    def test_rejects_ambiguous_shipping_amount(self):
        ambiguous = response()
        ambiguous["payment_inf"] *= 2
        client, _ = client_for(ambiguous)
        with self.assertRaisesRegex(NamhaeError, "배송비 내역 형식"):
            client.fetch_order(ORDER)


class NamhaeCollectionTest(unittest.TestCase):
    def test_same_order_updates_local_and_remote_and_keeps_failures_independent(self):
        requested = split_order_numbers(f"{ORDER}\n{OTHER}, {ORDER}")
        self.assertEqual(requested, (ORDER, OTHER))
        cfg = Config(namhae_member_id="member", namhae_api_key="key", namhae_order_numbers=requested,
                     supabase_url="https://example.test", supabase_secret_key="testing")
        missing = {"result_code": "9994"}
        client, _ = client_for(missing, response(OTHER), missing, response(OTHER, "24,000"))
        rest = Mock()
        sync = SupabaseSync(rest)
        with closing(Store(":memory:")) as store, patch("ledger.jobs.NamhaeClient", return_value=client), \
                patch("ledger.jobs.supabase", return_value=sync):
            for _ in range(2):
                ok, message = collect_namhae(cfg, store)
                self.assertFalse(ok)
                self.assertIn("1/2건", message)
            orders = store.conn.execute("SELECT * FROM namhae_orders").fetchall()
            items = store.conn.execute("SELECT * FROM namhae_order_items").fetchall()
            self.assertEqual(len(orders), 1)
            self.assertEqual(len(items), 1)
            self.assertEqual((orders[0]["shipping_amount"], orders[0]["pending_upload"]), (24000, 0))
            calls = rest.call_args_list
            self.assertEqual([c.args[1] for c in calls], ["namhae_orders", "namhae_order_items"] * 2)
            self.assertEqual(calls[-1].args[2]["on_conflict"], "order_no,pro_no")
            self.assertNotIn(PRIVATE, repr(calls))
            self.assertNotIn("pending_upload", calls[-2].args[3][0])

    def test_server_failure_keeps_pending_for_retry_even_if_new_lookup_fails(self):
        cfg = Config(namhae_member_id="member", namhae_api_key="key", namhae_order_numbers=(ORDER,),
                     supabase_url="https://example.test", supabase_secret_key="testing")
        client, _ = client_for(response(), {"result_code": "9994"})
        rest = Mock(side_effect=[None, SupabaseError(PRIVATE), None, None])
        sync = SupabaseSync(rest)
        with closing(Store(":memory:")) as store, patch("ledger.jobs.NamhaeClient", return_value=client), \
                patch("ledger.jobs.supabase", return_value=sync):
            ok, message = collect_namhae(cfg, store)
            self.assertFalse(ok)
            self.assertNotIn(PRIVATE, message)
            self.assertEqual(store.conn.execute("SELECT pending_upload FROM namhae_orders").fetchone()[0], 1)
            ok, message = collect_namhae(cfg, store)
            self.assertFalse(ok)
            self.assertIn("서버에 1건", message)
            self.assertEqual(store.conn.execute("SELECT pending_upload FROM namhae_orders").fetchone()[0], 0)
            self.assertEqual(sync.push_namhae(store), 0)

    def test_scheduled_collection_skips_practice_mode_and_is_independent_of_coupang_result(self):
        with TemporaryDirectory() as folder:
            cfg = Config(db_path=str(Path(folder) / "ledger.sqlite3"),
                         namhae_member_id="member", namhae_api_key="key", namhae_order_numbers=(ORDER,))
            coupang_result = RunResult("test", "failed")
            with patch("ledger.jobs.run_sync", return_value=coupang_result), \
                    patch("ledger.jobs.write_snapshot"), \
                    patch("ledger.jobs.collect_fx", return_value=(0, None)), \
                    patch("ledger.jobs.collect_namhae", return_value=(True, "수집했어요.")) as collect:
                run_collection(cfg, MemoryNotifier(), client=object(), mode="mock")
                collect.assert_not_called()
                self.assertIs(run_collection(replace(cfg, mode="live"), MemoryNotifier(),
                                              client=object(), mode="live"), coupang_result)
                collect.assert_called_once()


FIXTURE = Path(__file__).with_name("fixtures") / "namhae_ex301_sample.json"
FAKE_PRIVATE = ("가짜수취인홍길동", "FAKE HONG", "비밀로", "010-0000-1234", "fake-person@example.invalid",
                "P000000000001", "FAKETRACK123", "010-1111-2222", "가짜 비밀 대화", "가짜 가게 이름")


class NamhaeOptionalFieldsTest(unittest.TestCase):
    """매뉴얼로 확인 못 한 칸(수량·단가·옵션·주소·날짜)은 있으면 읽고, 없거나 이상하면 비워 둔다(주문 전체를 실패로 두지 않음)."""

    def order(self):
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        client, _ = client_for(data)
        return client.fetch_order("26D000301")

    def test_reads_candidates_when_present_and_derives_unit_price_from_total(self):
        order = self.order()
        clock, holder, tumbler = order.items
        self.assertEqual((clock["quantity"], clock["unit_price_cny"], clock["price_from_total"]), (60, "28.5", False))
        self.assertEqual((clock["option_text"], clock["item_url"]), ("화이트", "https://detail.1688.com/offer/000.html"))
        self.assertEqual(clock["status_changed_at"], "2026-12-05")
        # 합계만 있으면 단가 = 합계 ÷ 수량, 표시를 켠다
        self.assertEqual((holder["quantity"], holder["unit_price_cny"], holder["price_from_total"]), (80, "14.2", True))
        # 형식이 이상한 값은 비우고 칸 이름만 남긴다(값은 남기지 않음)
        self.assertEqual((tumbler["quantity"], tumbler["unit_price_cny"]), (None, None))
        self.assertEqual(order.unread_fields, ["pro_cnt", "pro_price"])
        self.assertEqual((order.ordered_on, order.status_changed_at), ("2026-12-01", "2026-12-05T14:30:00+09:00"))

    def test_private_values_never_reach_the_order_or_local_store(self):
        order = self.order()
        with closing(Store(":memory:")) as store:
            store.save_namhae_order(order, "2026-12-06T09:00:00+09:00")
            dump = "\n".join(store.conn.iterdump())
            row = store.conn.execute("SELECT * FROM namhae_order_items WHERE pro_no='2'").fetchone()
        for leaked in FAKE_PRIVATE:
            self.assertNotIn(leaked, repr(order))
            self.assertNotIn(leaked, dump)
        self.assertEqual((row["quantity"], row["unit_price_cny"], row["price_from_total"]), (80, "14.2", 1))

    def test_field_helpers(self):
        from ledger.namhae_fields import _datetime, _decimal, _int, is_private_key
        self.assertEqual([_int(v) for v in ("1,200", 3, 0, -1, "3.5", True, 2_000_000)], [1200, 3, None, None, None, None, None])
        self.assertEqual([_decimal(v) for v in ("12.50", 3, "1,234.5", "-1", "1.23456", "¥3")], ["12.5", "3", "1234.5", None, None, None])
        self.assertEqual(_datetime("20261201"), "2026-12-01")
        self.assertIsNone(_datetime("2026-13-01"))
        for key in ("cons_nm_kr", "rcv_hp", "receiver_tel", "pccc", "cust_no", "trk_no", "buyer_email", "ord_nm", "zip_code",
                    "emergency_contact", "result_msg", "name"):
            self.assertTrue(is_private_key(key), key)
        for key in ("pro_nm", "state_nm", "pro_cnt", "pro_price", "pro_url", "order_no", "shop_label"):
            self.assertFalse(is_private_key(key), key)


class NamhaeInspectTest(unittest.TestCase):
    def test_inspect_masks_private_and_unknown_values_and_reports_matches(self):
        from ledger.namhae_inspect import inspect_response, render_markdown, render_text
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        report = inspect_response(data)
        text = render_text(report)
        doc = render_markdown(report, "테스트 파일", "2026-12-14")
        for leaked in FAKE_PRIVATE:
            self.assertNotIn(leaked, text)
            self.assertNotIn(leaked, doc)
        self.assertIn("값 숨김(개인정보)", text)
        self.assertIn("성공 · 상품 3줄", report.parse_message)
        rows = {r.path: r for r in report.rows}
        self.assertTrue(rows["cons_hp"].private)
        self.assertEqual(rows["pro_inf[].trk_no"].sample, "값 숨김(개인정보)")
        self.assertNotIn("chat_inf[].chat_cont", rows)          # 개인정보 칸 안쪽은 보지 않는다
        self.assertIn("전화번호처럼 보임", rows["etc_info"].sample)
        self.assertIn("수량(quantity) 후보 1번", rows["pro_inf[].pro_cnt"].match)
        self.assertEqual(rows["pro_inf[].pro_cnt"].sample, "'60'")
        # 공개 문서에는 상품명·상품 주소도 모양만
        self.assertNotIn("무소음 탁상시계", doc)
        self.assertNotIn("1688.com", doc)
        self.assertIn("'60'", doc)
        fields = {(r.field.column, r.field.level): r for r in report.fields}
        self.assertEqual((fields[("quantity", "item")].matched_key, fields[("quantity", "item")].readable,
                          fields[("quantity", "item")].unread), ("pro_cnt", 2, 1))
        self.assertIn("추정 (CONFIRMED=False)", doc)
        self.assertTrue(report.warnings)   # etc_info 가 막는 목록에 없다고 알려 준다

    def test_cli_updates_only_the_marked_section_of_the_doc(self):
        from ledger.__main__ import main
        from ledger.namhae_inspect import DEFAULT_DOC, DOC_END, DOC_START
        self.assertTrue(DEFAULT_DOC.exists(), "docs/reference/namhae-api.md 가 있어야 한다")
        self.assertIn(DOC_START, DEFAULT_DOC.read_text(encoding="utf-8"))
        with TemporaryDirectory() as folder:
            doc = Path(folder) / "namhae-api.md"
            doc.write_text(f"# 앞\n{DOC_START}\n예전\n{DOC_END}\n뒤\n", encoding="utf-8")
            out = io.StringIO()
            with patch("sys.stdout", out):
                self.assertEqual(main(["--env", str(Path(folder) / ".env"), "namhae-inspect", "--file", str(FIXTURE),
                                       "--doc", str(doc)]), 0)
            written = doc.read_text(encoding="utf-8")
        self.assertTrue(written.startswith("# 앞\n"))
        self.assertTrue(written.rstrip().endswith("뒤"))
        self.assertNotIn("예전", written)
        self.assertIn("`pro_inf[].pro_cnt`", written)
        for leaked in FAKE_PRIVATE:
            self.assertNotIn(leaked, out.getvalue())
            self.assertNotIn(leaked, written)


class NamhaeStorageTest(unittest.TestCase):
    def test_old_local_file_gets_new_columns(self):
        import sqlite3
        with TemporaryDirectory() as folder:
            path = str(Path(folder) / "old.sqlite3")
            conn = sqlite3.connect(path)
            conn.executescript(
                "CREATE TABLE namhae_orders (order_no TEXT PRIMARY KEY, order_status TEXT NOT NULL, shipping_amount INTEGER,"
                " shipping_payment_status TEXT, updated_at TEXT NOT NULL, pending_upload INTEGER NOT NULL DEFAULT 1);"
                "CREATE TABLE namhae_order_items (order_no TEXT NOT NULL, pro_no TEXT NOT NULL, product_code TEXT NOT NULL,"
                " product_name TEXT NOT NULL, product_status TEXT NOT NULL, shop_order_no TEXT NOT NULL, updated_at TEXT NOT NULL,"
                " PRIMARY KEY (order_no, pro_no));")
            conn.close()
            with closing(Store(path)) as store:
                columns = {r[1] for r in store.conn.execute("PRAGMA table_info(namhae_order_items)")}
                self.assertTrue({"quantity", "unit_price_cny", "price_from_total", "option_text", "item_url"} <= columns)

    def test_push_skips_new_columns_when_server_sql_is_missing(self):
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        client, _ = client_for(data)
        order = client.fetch_order("26D000301")
        calls = []

        def transport(method, path, params, body, headers):
            calls.append((path, body))
            if any("quantity" in row or "ordered_on" in row for row in body):
                raise SupabaseError('Supabase 400: {"code":"PGRST204","message":"Could not find the \'quantity\' column"}')
            return None

        with closing(Store(":memory:")) as store:
            store.save_namhae_order(order, "2026-12-06T09:00:00+09:00")
            out = io.StringIO()
            with patch("sys.stdout", out):
                self.assertEqual(SupabaseSync(transport).push_namhae(store), 1)
            self.assertIn("namhae_stock.sql", out.getvalue())
            self.assertEqual(store.conn.execute("SELECT pending_upload FROM namhae_orders").fetchone()[0], 0)
        sent = [body for path, body in calls if path == "namhae_order_items"][-1]
        self.assertEqual(set(sent[0]), {"order_no", "pro_no", "product_code", "product_name", "product_status",
                                        "shop_order_no", "updated_at"})

    def test_push_sends_new_columns_when_server_has_them(self):
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        client, _ = client_for(data)
        rest = Mock()
        with closing(Store(":memory:")) as store:
            store.save_namhae_order(client.fetch_order("26D000301"), "2026-12-06T09:00:00+09:00")
            SupabaseSync(rest).push_namhae(store)
        orders, items = rest.call_args_list[0].args[3], rest.call_args_list[1].args[3]
        self.assertEqual(orders[0]["ordered_on"], "2026-12-01")
        self.assertIs(items[1]["price_from_total"], True)
        self.assertEqual(items[1]["unit_price_cny"], "14.2")
        for leaked in FAKE_PRIVATE:
            self.assertNotIn(leaked, repr(rest.call_args_list))

    def test_namhae_stock_sql_has_no_personal_columns(self):
        import re
        sql = (Path(__file__).resolve().parents[2] / "supabase" / "namhae_stock.sql").read_text(encoding="utf-8")
        columns = re.findall(r"add column if not exists ([a-z_]+)", sql) + re.findall(r"^\s{4}([a-z_]+)\s+(?:text|uuid|integer|boolean|timestamptz)", sql, re.M)
        self.assertIn("quantity", columns)
        for column in columns:
            self.assertNotRegex(column, r"(name|phone|addr|post|zip|email|receiver|orderer|requester|trk|pccc|tel)")
