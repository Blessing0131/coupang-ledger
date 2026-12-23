"""트레이와 PC 장부가 같은 수집 이력과 잠금을 사용한다."""
from __future__ import annotations

import json
import os
from contextlib import closing
from datetime import date, datetime, timedelta
from . import paths
from .alerts import Notifier
from .config import load_config
from .jobs import run_collection
from .runlock import AlreadyRunning, RunLock
from .store import Store
from .timeutil import now_kst


def latest(store, mode):
    return store.conn.execute(
        "SELECT started_at, status, counts_json FROM sync_runs WHERE mode=? "
        "AND coalesce(json_extract(counts_json,'$.replay'),0)=0 ORDER BY started_at DESC LIMIT 1",
        (mode,)).fetchone()


def last_attempt(store, mode):
    row = latest(store, mode)
    return datetime.fromisoformat(row["started_at"]) if row else None


RETRY_MINUTES = (30, 60, 120)


def retry_count(store, mode):
    """인터넷·쿠팡 일시 오류나 업로드 실패가 연달아 난 횟수. 인증 실패·호출 한도는 세지 않는다."""
    count, later = 0, None
    for row in store.conn.execute(
            "SELECT started_at, status, counts_json FROM sync_runs WHERE mode=? "
            "AND coalesce(json_extract(counts_json,'$.replay'),0)=0 ORDER BY started_at DESC LIMIT 4", (mode,)):
        started = datetime.fromisoformat(row["started_at"])
        counts = json.loads(row["counts_json"] or "{}")
        temporary = (counts.get("error_kind") == "transient" if row["status"] == "failed"
                     else counts.get("upload") == "failed")
        if not temporary or (later and later - started > timedelta(hours=3)):
            break
        count, later = count + 1, started
    return count


def next_auto(last, minutes, now, retries=0):
    if not last:
        return now
    if 0 < retries <= len(RETRY_MINUTES):   # 잠깐의 오류는 6시간을 기다리지 않는다
        return max(now, last + timedelta(minutes=RETRY_MINUTES[retries - 1]))
    # 자정 직전의 수집으로 아침 갱신이 밀리지 않게 하되 6시간 내 중복은 막는다.
    due = last + timedelta(minutes=max(360, minutes))
    morning = last.replace(hour=8, minute=0, second=0, microsecond=0)
    if last >= morning:
        morning += timedelta(days=1)
    if minutes <= 1440:
        due = min(due, max(morning, last + timedelta(hours=6)))
    return max(now, due)


def result_code(status, counts, yesterday, through=None):
    if status not in ("success", "partial"):
        return 13
    if counts.get("upload") in ("failed", "pending"):
        return 14
    names = ("orders", "claims", "cancels", "sales", "payouts", "rocket_growth_orders")
    for key in names:
        section = counts.get("sections", {}).get(key, {})
        start, end = section.get("attempt", ["", ""])
        if section.get("status") != "success" or not start <= yesterday <= (through or yesterday) <= end:
            return 12
    return 0 if status == "success" else 12


def run_due(config, notifier, now=None):
    """RunLock 안에서 다시 확인한다. 같은 PC에서 창을 여러 번 열어도 중복 수집하지 않는다."""
    now = now or now_kst()
    yesterday = (now.date() - timedelta(days=1)).isoformat()
    with closing(Store(config.db_path)) as store:
        row = latest(store, config.mode)
        if row and next_auto(datetime.fromisoformat(row["started_at"]), config.collect_every_minutes, now,
                             retry_count(store, config.mode)) > now:
            code = result_code(row["status"], json.loads(row["counts_json"] or "{}"), yesterday)
            return 10 if not code else code
    result = run_collection(config, notifier, today=now.date(), now=now)
    return result_code(result.status, result.counts, yesterday)


def manual_refresh(config, notifier, args, now):
    period = None
    yesterday = now.date() - timedelta(days=1)
    if args != ["--pc-all"]:
        if len(args) != 3 or args[0] != "--pc-range":
            return 17
        try:
            start, end = map(date.fromisoformat, args[1:])
        except ValueError:
            return 17
        if not start <= end <= yesterday or (end - start).days >= 31:
            return 17
        period = (start, end)
    # Suppress double clicks across processes, including failed attempts.
    with closing(Store(config.db_path)) as store:
        row = store.conn.execute("SELECT started_at FROM sync_runs WHERE mode=? ORDER BY started_at DESC LIMIT 1",
                                 (config.mode,)).fetchone()
        if row and now - datetime.fromisoformat(row[0]) < timedelta(minutes=10):
            return 18
    result = run_collection(config, notifier, today=now.date(), now=now, period=period)
    left, right = period or (yesterday, yesterday)
    return result_code(result.status, result.counts, left.isoformat(), right.isoformat())


def pc_refresh(args):
    """별도 PC 실행기가 호출하는 고정 진입점. 표준 출력으로 자료나 설정값을 전달하지 않는다."""
    home = paths.app_home()
    os.chdir(home)
    config = load_config(paths.env_path())
    if config.mode != "live" or not config.has_coupang_keys:
        return 11
    try:
        with RunLock(home / "ledger.lock"):
            if args == ["--pc-refresh"]:
                return run_due(config, Notifier(config))
            return manual_refresh(config, Notifier(config), args, now_kst())
    except AlreadyRunning:
        return 15
    except Exception:
        return 13
