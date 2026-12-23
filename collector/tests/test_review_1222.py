"""2026-12-22 검증 보고서(bd06047)에서 찾은 수집기 문제의 회귀 시험. 모두 가상 자료다."""
import json
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from ledger.alerts import MemoryNotifier
from ledger.automatic import next_auto, retry_count, run_due
from ledger.config import Config
from ledger.coupang_client import AuthError, PermanentError, RateLimitedError, TransientError
from ledger.diagnose import error_summary, redact
from ledger.mock_coupang import MockCoupangClient
from ledger.report import claim_deductions
from ledger.runner import run_sync
from ledger.store import Store
from ledger.timeutil import KST
from ledger.tools import support_report

TODAY = date(2027, 1, 20)
NOW = datetime(2027, 1, 20, 8, tzinfo=KST)
PRIVATE = ["홍길동", "010-1234-5678", "01012345678", "서울시 가상구 1로 2", "P123456789012", "buyer@example.com",
           "문 앞에 놓아 주세요", "사이즈가 작아서 홍길동이 반품"]


def test_redact_keeps_only_listed_values():
    record = {
        "orderId": 123456789012, "shipmentBoxId": "9876543210", "status": "DELIVERING", "orderedAt": "2027-01-02T10:00:00+09:00",
        "cancelReason": PRIVATE[7], "parcelPrintMessage": PRIVATE[6], "invoiceNumber": "123412341234",
        "receiver": {"name": PRIVATE[0], "addr1": PRIVATE[3], "safeNumber": PRIVATE[1]},
        "overseaShippingInfoDto": {"personalCustomsClearanceCode": PRIVATE[4], "ordererPhoneNumber": PRIVATE[1]},
        "newUnknownField": PRIVATE[1], "anotherNumber": 1012345678, "status2": PRIVATE[0],
        "orderItems": [{"vendorItemId": 77, "vendorItemName": "가상 시계", "orderPrice": {"units": 1000, "currencyCode": "KRW"},
                        "shippingCount": 2, "salesPrice": "15000.0", "etcInfoValue": PRIVATE[5], "extraProperties": {"메모": PRIVATE[0]}}],
        "settlementStatus": None, "refer": "", "serviceFeeRatio": 10.8, "count": PRIVATE[1], "receiptStatus": PRIVATE[0],
    }
    clean = redact([record])
    text = json.dumps(clean, ensure_ascii=False)
    for value in [*PRIVATE, "123412341234", "123456789012", "9876543210", "1012345678"]:
        assert value not in text
    row = clean[0]
    assert set(row) == set(record)   # 칸 이름은 모두 남아야 원인을 찾을 수 있다
    assert (row["status"], row["orderedAt"], row["serviceFeeRatio"]) == ("DELIVERING", record["orderedAt"], 10.8)
    item = row["orderItems"][0]
    assert (item["vendorItemId"], item["vendorItemName"], item["shippingCount"], item["salesPrice"]) == (77, "가상 시계", 2, "15000.0")
    assert item["orderPrice"]["currencyCode"] == "KRW"
    assert row["orderId"] == "<숫자 12자>"
    assert redact(clean) == clean


def test_error_summary_has_no_response_text():
    assert error_summary(PermanentError("400 요청 오류: 홍길동 A00012345 1.2.3.4")) == "PermanentError: 400"
    assert error_summary(KeyError("orderId")) == "KeyError: orderId"
    assert error_summary(KeyError("홍길동")) == "KeyError"
    assert error_summary(ValueError("invalid literal for int(): '010-1234-5678'")) == "ValueError"


def test_support_report_filters_old_diagnostics_and_log(tmp_path):
    cfg = Config(db_path=str(tmp_path / "a.db"), vendor_id="A00012345")
    folder = tmp_path / "diagnostics"
    folder.mkdir()
    (folder / "claims.json").write_text(json.dumps(
        {"saved_at": "2027-01-01T00:00:00", "ok": False, "error": "ValueError: " + PRIVATE[1],
         "sample": [{"cancelReason": PRIVATE[7], "etcInfoValue": PRIVATE[5], "receiptStatus": "RETURNS_UNCHECKED"}]},
        ensure_ascii=False), encoding="utf-8")
    (folder / "sales.json").write_text("{" + PRIVATE[0], encoding="utf-8")
    log = tmp_path / "c.log"
    log.write_text(f"매출 건너뜀: 400 A00012345 {PRIVATE[1]} {PRIVATE[2]} {PRIVATE[5]}\n", encoding="utf-8")
    store = Store(cfg.db_path)
    try:
        report = support_report(store, cfg, log)
    finally:
        store.close()
    for value in [*PRIVATE, "A00012345"]:
        assert value not in report
    assert "RETURNS_UNCHECKED" in report and "cancelReason" in report and "매출 건너뜀" in report


class Failing(MockCoupangClient):
    def __init__(self, exc):
        super().__init__(anchor=TODAY)
        self.exc = exc

    def list_ordersheets(self, *args, **kwargs):
        raise self.exc


def sync(cfg, client, store, notifier=None, today=TODAY):
    return run_sync(cfg, client, store, notifier or MemoryNotifier(), today=today, mode="live")


def test_alerts_leave_vendor_and_ip_on_the_pc(tmp_path):
    cfg = Config(db_path=str(tmp_path / "a.db"))
    store = Store(cfg.db_path)
    body = "vendor A00012345 ip 203.0.113.9 denied"
    try:
        for exc, kind in [(AuthError("403 " + body), "auth"), (RateLimitedError("429 " + body, None), "limit"),
                          (TransientError("503 " + body), "transient"), (PermanentError("400 " + body), "other")]:
            notifier = MemoryNotifier()
            result = sync(cfg, Failing(exc), store, notifier)
            assert result.status == "failed" and result.counts["error_kind"] == kind
            sent = " ".join(notifier.sent)
            assert "수집 실패" in sent and "A00012345" not in sent and "203.0.113.9" not in sent
            assert body in result.error   # PC 상태 창에는 원인이 그대로 남는다
    finally:
        store.close()


def add_run(store, key, started, status, **counts):
    store.start_run(key, "live", started.isoformat(), "2027-01-19", "2027-01-20")
    store.finish_run(key, started.isoformat(), status, counts=counts)


def test_temporary_failures_retry_soon_but_only_three_times(tmp_path):
    store = Store(str(tmp_path / "a.db"))
    try:
        started, waits = NOW, []
        for i in range(4):
            add_run(store, f"r{i}", started, "failed", error_kind="transient")
            due = next_auto(started, 720, started, retry_count(store, "live"))
            waits.append((due - started).total_seconds() / 60)
            started = due
        assert waits == [30, 60, 120, 720]
        add_run(store, "ok", started, "success", upload="success")
        assert retry_count(store, "live") == 0
        add_run(store, "up", started + timedelta(minutes=1), "success", upload="failed")
        assert retry_count(store, "live") == 1
        for kind in ("auth", "limit", "other"):
            started += timedelta(hours=1)
            add_run(store, kind, started, "failed", error_kind=kind)
            assert retry_count(store, "live") == 0
    finally:
        store.close()


def test_run_due_retries_after_thirty_minutes(tmp_path):
    cfg = Config(db_path=str(tmp_path / "a.db"), mode="live")
    store = Store(cfg.db_path)
    add_run(store, "r", NOW, "failed", error_kind="transient")
    store.close()
    with patch("ledger.automatic.run_collection") as run:
        run.return_value.status, run.return_value.counts = "failed", {}
        run_due(cfg, MemoryNotifier(), NOW + timedelta(minutes=29))
        run.assert_not_called()
        run_due(cfg, MemoryNotifier(), NOW + timedelta(minutes=30))
        run.assert_called_once()


class LateReturn(MockCoupangClient):
    """1월 1일에 접수해 14일이 지난 뒤 완료되는 반품. 접수일로만 조회된다."""

    def __init__(self, anchor, done):
        super().__init__(anchor=anchor)
        self.done, self.asked = done, []

    def list_return_requests(self, day_from, day_to, token=None, cancel_type="RETURN"):
        self.asked.append((cancel_type, day_from))
        opened = date(2027, 1, 1)
        rows = [{"receiptId": 5, "orderId": 7, "receiptType": "RETURN", "createdAt": "2027-01-01T12:00:00",
                 "receiptStatus": "RETURNS_COMPLETED" if self.done else "RETURNS_UNCHECKED",
                 "returnItems": [{"vendorItemId": 77, "cancelCount": 1}]}]
        return {"code": 200, "data": rows if cancel_type == "RETURN" and day_from <= opened <= day_to else [], "nextToken": None}


def test_return_finished_after_two_weeks_is_deducted(tmp_path):
    cfg = Config(db_path=str(tmp_path / "a.db"), refetch_days=14, initial_backfill_days=30)
    store = Store(cfg.db_path)
    try:
        assert sync(cfg, LateReturn(date(2027, 1, 10), False), store, today=date(2027, 1, 10)).status != "failed"
        late = LateReturn(date(2027, 1, 30), True)
        sync(cfg, late, store, today=date(2027, 1, 30))
        assert ("RETURN", date(2027, 1, 1)) in late.asked
        assert all(start > date(2027, 1, 1) for kind, start in late.asked if kind == "CANCEL")
        status = store.conn.execute("SELECT claim_status FROM claims WHERE receipt_id='5'").fetchone()[0]
        assert status == "RETURNS_COMPLETED"
        after = LateReturn(date(2027, 1, 31), True)
        sync(cfg, after, store, today=date(2027, 1, 31))
        assert min(start for kind, start in after.asked if kind == "RETURN") > date(2027, 1, 10)
        claim_deductions(store)
    finally:
        store.close()


def test_open_claim_is_followed_for_ninety_days_only(tmp_path):
    store = Store(str(tmp_path / "a.db"))
    try:
        row = {"claim_key": "1:2", "receipt_id": "1", "order_id": "3", "vendor_item_id": "2", "claim_type": "RETURN",
               "claim_status": "RETURNS_UNCHECKED", "quantity": 1, "shipment_quantities": None,
               "created_at": "2026-10-01T10:00:00+09:00", "source": "api", "updated_at": "x"}
        store.upsert("claims", [row])
        find = lambda since, **k: store.oldest_open_claim(k.get("source", "api"), cancel=k.get("cancel", False), since=since)
        assert find(date(2026, 10, 1)) == date(2026, 10, 1)
        assert find(date(2026, 10, 2)) is None
        assert find(date(2026, 9, 1), cancel=True) is None
        assert find(date(2026, 9, 1), source="mock") is None
    finally:
        store.close()


# ---- 2026-12-23: WING 자료가 없는 날에 보여 줄 주문 잠정 합계

def order(day, option, quantity, amount, source="api", box="1", number="10"):
    return {"shipment_box_id": box, "order_id": number, "vendor_item_id": option, "ordered_at": f"{day}T10:00:00+09:00",
            "product_name": "가상 상품", "quantity": quantity, "order_amount": amount, "status": "ACCEPT",
            "source": source, "updated_at": "x"}


def test_pc_order_days_subtracts_finished_returns_and_marks_unfinished_days(tmp_path):
    import json as _json

    from ledger.report import pc_order_days
    store = Store(str(tmp_path / "a.db"))
    try:
        rows = [order("2027-01-18", "77", 3, 30000), order("2027-01-18", "88", 1, 9000, number="11"),
                order("2027-01-18", "99", 2, 40000, source="rocket_growth_api", number="12", box="R"),
                order("2027-01-20", "77", 1, 10000, number="13", box="13"), order("2026-12-01", "77", 1, 5, number="14", box="14"),
                order("2027-01-18", "77", 9, 99999, source="mock", number="15", box="M")]
        columns = {r["name"] for r in store.conn.execute("PRAGMA table_info(orders)")}
        store.upsert("orders", [{k: v for k, v in r.items() if k in columns} for r in rows])
        claim = {"claim_type": "RETURN", "shipment_quantities": None, "created_at": "2027-01-19T10:00:00+09:00",
                 "source": "api", "updated_at": "x"}
        store.upsert("claims", [
            {**claim, "claim_key": "1:77", "receipt_id": "1", "order_id": "10", "vendor_item_id": "77",
             "claim_status": "RETURNS_COMPLETED", "quantity": 1},
            {**claim, "claim_key": "2:88", "receipt_id": "2", "order_id": "11", "vendor_item_id": "88",
             "claim_status": "RETURNS_UNCHECKED", "quantity": 1}])
        store.set_state("coverage:live", _json.dumps({
            "orders": {"settled": [["2027-01-01", "2027-01-19"]]},
            "rocket_growth_orders": {"settled": [["2027-01-01", "2027-01-18"]]}}), "x")
        days = {d["date"]: d for d in pc_order_days(store, TODAY)}
        assert [(i["vendorItemId"], i["channel"], i["quantity"], i["amount"]) for i in days["2027-01-18"]["items"]] == [
            ("77", "seller", 2, 20000), ("88", "seller", 1, 9000), ("99", "growth", 2, 40000)]
        assert (days["2027-01-18"]["seller"], days["2027-01-18"]["growth"]) == (True, True)
        assert days["2027-01-19"] == {"date": "2027-01-19", "seller": True, "growth": False, "items": []}
        assert (days["2027-01-20"]["seller"], days["2027-01-20"]["growth"]) == (False, False)
        assert min(days) == "2027-01-01"
        for day in days.values():
            for item in day["items"]:
                assert set(item) == {"vendorItemId", "name", "channel", "amount", "quantity"}
    finally:
        store.close()


def test_a_day_is_settled_only_after_it_ends():
    from ledger import coverage
    sections = {}
    evening, morning = "2027-01-19T20:00:00+09:00", "2027-01-20T08:00:00+09:00"
    coverage.record(sections, "orders", date(2027, 1, 5), date(2027, 1, 19), evening, True, False)
    assert sections["orders"]["settled"] == [["2027-01-05", "2027-01-18"]]
    # 과거만 다시 받았다고 어제 저녁에 덜 받은 19일이 완료되지는 않는다.
    coverage.record(sections, "orders", date(2027, 1, 1), date(2027, 1, 3), morning, True, True)
    assert sections["orders"]["settled"] == [["2027-01-01", "2027-01-03"], ["2027-01-05", "2027-01-18"]]
    coverage.record(sections, "orders", date(2027, 1, 6), date(2027, 1, 20), morning, False, False)
    assert sections["orders"]["settled"][-1][1] == "2027-01-18"
    coverage.record(sections, "orders", date(2027, 1, 6), date(2027, 1, 20), morning, True, False)
    assert sections["orders"]["settled"][-1] == ["2027-01-05", "2027-01-19"]
    old = {"orders": {"coverage": [["2026-12-01", "2027-01-19"]]}}
    coverage.record(old, "orders", date(2027, 1, 20), date(2027, 1, 20), morning, True, False)
    assert old["orders"]["settled"] == [["2026-12-01", "2027-01-18"]]


def test_collection_leaves_pc_orders_only_in_live_mode(tmp_path):
    from ledger.jobs import run_collection
    cfg = Config(db_path=str(tmp_path / "a.db"), snapshot_path=str(tmp_path / "s.json"))
    path = tmp_path / "pc-orders.json"
    with patch("ledger.jobs.collect_fx", return_value=(0, "")), patch("ledger.jobs.current_public_ip", return_value=None):
        run_collection(cfg, MemoryNotifier(), client=MockCoupangClient(anchor=TODAY), mode="mock", today=TODAY)
        assert not path.exists()
        run_collection(cfg, MemoryNotifier(), client=MockCoupangClient(anchor=TODAY), mode="live", today=TODAY)
    body = json.loads(path.read_text(encoding="utf-8"))
    assert body["version"] == 1 and body["mode"] == "live" and body["days"]
    assert not (tmp_path / "pc-orders.json.pending").exists()
    text = path.read_text(encoding="utf-8")
    assert "receiver" not in text and "phone" not in text.lower()
