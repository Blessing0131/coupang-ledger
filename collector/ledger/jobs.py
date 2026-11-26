"""수집 한 번(쿠팡 → 로컬 장부 → Supabase → 화면용 파일). 명령줄과 트레이 앱이 같이 쓴다."""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

from .alerts import Notifier
from .config import Config
from .coupang_client import CoupangClient
from .export import write_snapshot
from .mock_coupang import MockCoupangClient
from .runner import KEY_LIFETIME_DAYS, RunResult, current_public_ip, run_sync
from .store import Store
from .supabase_sync import SupabaseError, SupabaseSync, http_transport
from .timeutil import now_kst, today_kst


def make_client(config: Config, *, force_mock: bool = False, today: date | None = None):
    """연습 모드면 가짜 쿠팡, 실제 모드면 진짜 쿠팡. 실제 모드에서 키가 없으면 CoupangError."""
    if force_mock or config.mode == "mock":
        return MockCoupangClient(anchor=today or today_kst()), "mock"
    return CoupangClient(config.vendor_id, config.access_key, config.secret_key), "live"


def supabase(config: Config) -> SupabaseSync:
    return SupabaseSync(http_transport(config.supabase_url, config.supabase_secret_key))


def sync_with_supabase(config: Config, store: Store, result: RunResult, mode: str,
                       notifier: Notifier) -> str | None:
    """수집 결과를 올리고 화면에서 입력한 원가·비용을 내려받는다. 실패하면 오류 문장을 돌려준다."""
    sync = supabase(config)
    try:
        if store.get_state("supabase_pushed") is None:
            sync.push_local_costs(store)   # 명령어로 넣어 둔 원가를 먼저 올려 잃지 않게 한다
        if result.status == "success":
            counts = sync.push(store, result.started_at)
            store.set_state("supabase_pushed", now_kst().isoformat(), now_kst().isoformat())
            print(f"Supabase 올리기: {counts}")
        else:
            sync.push_runs(store)
        expires = (config.key_issued_at + timedelta(days=KEY_LIFETIME_DAYS)).isoformat() \
            if config.key_issued_at else ""
        sync.push_state({"mode": mode, "key_expires_on": expires}, now_kst().isoformat())
        pulled = sync.pull_costs_and_expenses(store)
        print(f"Supabase 내려받기: 원가 {pulled['product_costs']}줄, 비용 {pulled['expenses']}줄")
        store.set_state("last_supabase_error", "", now_kst().isoformat())
        return None
    except SupabaseError as exc:
        store.set_state("last_supabase_error", str(exc)[:300], now_kst().isoformat())
        notifier.send("Supabase 동기화 실패", f"로컬 장부는 정상입니다. 다음 수집 때 다시 올립니다. ({exc})")
        return str(exc)


def run_collection(config: Config, notifier: Notifier, *, client=None, mode: str | None = None,
                   today: date | None = None) -> RunResult:
    """수집 한 번. 클라이언트를 만들 수 없으면(키 없음 등) CoupangError 를 그대로 올린다."""
    today = today or today_kst()
    if client is None:
        client, mode = make_client(config, today=today)
    store = Store(config.db_path)
    try:
        ip_lookup = current_public_ip if mode == "live" else None
        result = run_sync(config, client, store, notifier, today=today, mode=mode, ip_lookup=ip_lookup)
        if config.supabase_configured:
            sync_with_supabase(config, store, result, mode, notifier)
        try:
            write_snapshot(store, today, mode, Path(config.snapshot_path), config.key_issued_at)
        except OSError as exc:   # 화면용 파일은 개발 편의용이라 실패해도 수집은 성공으로 본다
            print(f"화면용 파일을 쓰지 못했습니다: {exc}")
        return result
    finally:
        store.close()
