from datetime import datetime, timedelta
from unittest.mock import Mock, patch
from ledger.automatic import next_auto, run_due, result_code
from ledger.config import collection_minutes, Config
from ledger.store import Store
from ledger.timeutil import KST
from ledger.alerts import MemoryNotifier

NOW=datetime(2027,1,1,8,tzinfo=KST)
DAY="2026-12-31"

def test_auto_interval():
    assert [collection_minutes(x) for x in ("30","120","","360","1440")]==[720,720,720,360,1440]
    assert next_auto(NOW-timedelta(hours=9),720,NOW)==NOW
    assert next_auto(NOW-timedelta(minutes=30),720,NOW)==NOW+timedelta(hours=5,minutes=30)
    assert next_auto(NOW,720,NOW)==NOW+timedelta(hours=12)

def test_dedup_and_quality(tmp_path):
    cfg=Config(db_path=str(tmp_path/'a.db'))
    db=Store(cfg.db_path)
    stamp=NOW.isoformat()
    counts={"sections":{key:{"attempt":[DAY,DAY],"status":"success"} for key in
        ["orders","claims","cancels","sales","payouts","rocket_growth_orders"]}}
    db.start_run("r","mock",stamp,DAY,DAY)
    db.finish_run("r",stamp,"success",counts=counts)
    db.close()
    with patch("ledger.automatic.run_collection") as run:
        assert run_due(cfg,MemoryNotifier(),NOW+timedelta(minutes=45))==10
        run.assert_not_called()
    assert result_code("success",counts,"2027-01-01")==12
    assert result_code("partial",counts,DAY)==12
    assert result_code("success",{**counts,"upload":"failed"},DAY)==14


def test_rate_limit_stops_remaining_calls():
    import pytest
    from ledger.coupang_client import CoupangClient, RateLimitedError, call_with_retry
    for header, attempts in [(None,1),(0,1),(3600,1),(5,2)]:
        request = Mock(side_effect=RateLimitedError("limited",header))
        with pytest.raises(RateLimitedError):
            call_with_retry(request, sleep=lambda _:None)
        assert request.call_count==attempts
    client=CoupangClient("sample","sample","sample")
    with patch("ledger.coupang_client.call_with_retry",side_effect=RateLimitedError("limited",None)) as request:
        for _ in range(2):
            with pytest.raises(RateLimitedError):
                client._get("/sample",{})
        assert request.call_count==1


def test_collection_checks_yesterday_including_year_boundary(tmp_path,monkeypatch):
    from ledger.mock_coupang import MockCoupangClient
    from ledger.runner import run_sync
    monkeypatch.chdir(tmp_path)
    cfg=Config(db_path=str(tmp_path/'ledger.db'),refetch_days=0,initial_backfill_days=3)
    store=Store(cfg.db_path)
    try:
        for index in range(2):
            result=run_sync(cfg,MockCoupangClient(anchor=NOW.date()),store,MemoryNotifier(),
                            today=NOW.date(),mode="mock")
            assert result_code(result.status,result.counts,DAY)==0
            assert result.counts["sections"]["sales"]["attempt"][1]==DAY
            actual=store.conn.execute("SELECT count(*),sum(sale_amount) FROM sales").fetchone()
            if index==0:
                original=tuple(actual)
            else:
                assert tuple(actual)==original
    finally:
        store.close()


def test_pc_manual_period(tmp_path):
    from ledger.automatic import manual_refresh
    from types import SimpleNamespace
    cfg = Config(db_path=str(tmp_path/"manual.sqlite3"))
    notify = MemoryNotifier()
    with patch("ledger.automatic.run_collection",return_value=SimpleNamespace(status="success",counts={})) as run:
        for a,b in [("2026-11-01",DAY),(DAY,"2027-01-01"),("x",DAY),(DAY,"2026-12-30")]:
            assert manual_refresh(cfg,notify,["--pc-range",a,b],NOW)==17
        run.assert_not_called()
        assert manual_refresh(cfg,notify,["--pc-range",DAY,DAY],NOW)==12
        assert run.call_args.kwargs["period"]==(NOW.date()-timedelta(days=1),)*2
        manual_refresh(cfg,notify,["--pc-all"],NOW)
        assert run.call_args.kwargs["period"] is None
        store=Store(cfg.db_path)
        store.start_run("r","mock",NOW.isoformat(),DAY,DAY)
        store.close()
        assert manual_refresh(cfg,notify,["--pc-all"],NOW)==18
        assert run.call_count==2
