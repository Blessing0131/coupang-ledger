from datetime import date
import json
from unittest.mock import patch

from ledger.alerts import MemoryNotifier
from ledger.config import Config
from ledger.coupang_client import PermanentError
from ledger.jobs import sync_with_supabase
from ledger.mock_coupang import MockCoupangClient
from ledger.runner import run_sync
from ledger.store import Store
from ledger.supabase_sync import SupabaseError

TODAY = date(2026, 11, 30)


class Broken(MockCoupangClient):
    def list_revenue_history(self, *args):
        raise PermanentError("매출 조회 실패")


def test_partial(tmp_path):
    db = Store(":memory:")
    result = run_sync(Config(db_path=str(tmp_path/"ledger")), Broken(anchor=TODAY), db, MemoryNotifier(),
                      today=TODAY, mode="mock")
    assert result.status == "partial"
    assert db.last_success() is None
    sections = result.counts["sections"]
    assert sections["sales"]["failed"] == [["2026-09-01","2026-11-29"]]
    assert sections["orders"]["through"] == "2026-11-30"


def test_replay_and_gap():
    db = Store(":memory:")
    def run(today, period=None):
        return run_sync(Config(),MockCoupangClient(anchor=today),db,MemoryNotifier(),today=today,
                        mode="mock",period=period)
    run(date(2026,6,1))
    result = run(TODAY)
    assert result.counts["sections"]["orders"]["coverage"][0][1] == "2026-11-30"
    def totals():
        return [tuple(db.conn.execute(f"select count(*),sum({field}) from {table}").fetchone())
                for table,field in [("orders","order_amount"),("sales","settlement_amount"),
                                    ("claims","quantity"),("payouts","final_amount")]]
    period = date(2026,7,1), date(2026,7,31)
    run(TODAY,period)
    before = totals()
    again = run(TODAY,period)
    assert before == totals()
    assert again.counts["sections"]["orders"]["through"]=="2026-11-30"
    assert db.last_success()["run_id"] == result.run_id


def test_upload_failure():
    db=Store(":memory:")
    result=run_sync(Config(),MockCoupangClient(anchor=TODAY),db,MemoryNotifier(),today=TODAY,mode="mock")
    with patch("ledger.jobs.supabase") as mock:
        mock.return_value.push.side_effect=SupabaseError("offline")
        sync_with_supabase(Config(),db,result,"mock",MemoryNotifier())
    assert db.get_state("supabase_pushed") is None
    assert json.loads(db.recent_runs(1)[0]["counts_json"])["upload"]=="failed"


def test_failed_range_splits_and_rejoins():
    from ledger.coverage import record
    sections={}
    def day(n):
        return date(2026,11,n)
    record(sections,"orders",day(1),day(30),"2026-12-01T09:00:00+09:00",False,False)
    record(sections,"orders",day(11),day(20),"2026-12-01T09:00:00+09:00",True,True)
    assert sections["orders"]["failed"]==[["2026-11-01","2026-11-10"],["2026-11-21","2026-11-30"]]
    record(sections,"orders",day(1),day(30),"2026-12-01T09:00:00+09:00",True,True)
    assert sections["orders"]["failed"]==[]


def test_repeated_page_is_not_complete(tmp_path):
    class Loop(MockCoupangClient):
        def list_revenue_history(self, *args):
            return dict(data=[],hasNext=True,nextToken="again")
    db=Store(":memory:")
    result=run_sync(Config(db_path=str(tmp_path/"ledger")),Loop(anchor=TODAY),db,MemoryNotifier(),
                    today=TODAY,mode="mock")
    assert result.status=="partial"
    assert not result.counts["sections"]["sales"].get("coverage")
