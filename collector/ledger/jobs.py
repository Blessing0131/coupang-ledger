"""수집 한 번(쿠팡 → 로컬 장부 → Supabase → 화면용 파일). 명령줄과 트레이 앱이 같이 쓴다."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path

from .alerts import Notifier
from .config import Config
from .coupang_client import CoupangClient
from .export import write_pc_orders, write_snapshot
from .fx import collect_fx
from .mock_coupang import MockCoupangClient
from .namhae_client import NamhaeAuthError, NamhaeClient, NamhaeError
from .runner import KEY_LIFETIME_DAYS, RunResult, current_public_ip, run_sync
from .store import Store
from .summary import send_morning_summary
from .supabase_sync import SupabaseError, SupabaseSync, http_transport
from .timeutil import KST, now_kst, today_kst


def make_client(config: Config, *, force_mock: bool = False, today: date | None = None):
    """연습 모드면 가짜 쿠팡, 실제 모드면 진짜 쿠팡. 실제 모드에서 키가 없으면 CoupangError."""
    if force_mock or config.mode == "mock":
        return MockCoupangClient(anchor=today or today_kst()), "mock"
    return CoupangClient(config.vendor_id, config.access_key, config.secret_key), "live"


def supabase(config: Config) -> SupabaseSync:
    return SupabaseSync(http_transport(config.supabase_url, config.supabase_secret_key))


def collect_namhae(config: Config, store: Store) -> tuple[bool, str]:
    """등록한 남해운송 주문을 가져오고 지난번에 올리지 못한 주문도 다시 보낸다."""
    if not config.has_namhae_keys:
        return False, "남해운송 아이디와 API 키를 모두 입력해 주세요."
    if not config.namhae_order_numbers:
        return False, "가져올 남해운송 주문번호를 입력해 주세요."

    client = NamhaeClient(config.namhae_member_id, config.namhae_api_key)
    stamp = datetime.now(KST).isoformat(timespec="microseconds")
    collected = 0
    first_error = None
    for order_no in config.namhae_order_numbers:
        try:
            order = client.fetch_order(order_no)
        except NamhaeError as exc:
            first_error = first_error or str(exc)
            if isinstance(exc, NamhaeAuthError):
                break
            continue
        store.save_namhae_order(order, stamp)
        collected += 1

    messages = [f"남해운송 주문 {collected}/{len(config.namhae_order_numbers)}건을 가져왔어요."]
    if first_error:
        messages.append(first_error)
    upload_ok = True
    if config.supabase_configured:
        try:
            uploaded = supabase(config).push_namhae(store)
            if uploaded:
                messages.append(f"서버에 {uploaded}건을 올렸어요.")
        except SupabaseError:
            upload_ok = False
            messages.append("서버에 올리지 못했어요. 이 PC에 저장된 주문은 다음에 다시 올려요.")
    elif collected:
        messages.append("이 PC에 저장했어요.")
    message = " ".join(messages)
    store.set_state("last_namhae_result", message, stamp)
    return first_error is None and upload_ok, message


def push_fx_safely(sync: SupabaseSync, store: Store) -> int:
    """시장 환율 올리기. 실패해도 기록만 남기고 다른 올리기·내려받기는 계속한다(다음 수집 때 다시 올림)."""
    try:
        return sync.push_fx(store)
    except SupabaseError as exc:
        store.set_state("last_fx_error", f"환율을 장부 서버에 올리지 못했어요: {str(exc)[:200]}", now_kst().isoformat())
        print(f"환율 올리기 건너뜀: {exc}")
        return 0


def add_section_problem(store: Store, label: str) -> None:
    """이번 실행의 '못 가져온 부분'에 한 가지를 더한다(상태 창·아침 요약·문제 해결 정보에 보임)."""
    current = [p for p in (store.get_state("section_problems") or "").split(", ") if p]
    if label not in current:
        current.append(label)
    store.set_state("section_problems", ", ".join(current), now_kst().isoformat())


def push_fee_rates_safely(sync: SupabaseSync, store: Store) -> int:
    """옵션별 수수료율 올리기. 장부 서버가 잠시 멈춰도(5xx·429) 기록만 남기고 다른 올리기는 계속한다.
    이 PC에 남아 있으므로 다음 수집 때 다시 올린다."""
    try:
        return sync.push_fee_rates(store)
    except SupabaseError as exc:
        add_section_problem(store, "수수료율 올리기(장부 서버 오류)")
        print(f"수수료율 올리기 건너뜀: {exc}")
        return 0


def sync_with_supabase(config: Config, store: Store, result: RunResult, mode: str,
                       notifier: Notifier) -> str | None:
    """수집 결과를 올리고 화면에서 입력한 원가·비용을 내려받는다. 실패하면 오류 문장을 돌려준다."""
    sync = supabase(config)

    def mark_upload(status):
        result.upload = status
        result.counts["upload"] = status
        with store.conn:
            store.conn.execute("UPDATE sync_runs SET counts_json=? WHERE run_id=?",
                               (json.dumps(result.counts), result.run_id))

    mark_upload("pending")
    try:
        sync.push_runs(store)
        if store.get_state("supabase_pushed") is None:
            sync.push_local_costs(store)   # 명령어로 넣어 둔 원가를 먼저 올려 잃지 않게 한다
        if result.status in ("success", "partial"):
            counts = sync.push(store, result.started_at)
            if counts.get("rg_inventory_failed"):
                add_section_problem(store, "로켓그로스 재고 올리기(장부 서버 오류)")
            counts["option_fee_rates"] = push_fee_rates_safely(sync, store)
            counts["fx_daily"] = push_fx_safely(sync, store)
            print(f"Supabase 올리기: {counts}")
        else:
            push_fx_safely(sync, store)   # 환율은 쿠팡 수집 결과와 상관없이 올린다
        expires = (config.key_issued_at + timedelta(days=KEY_LIFETIME_DAYS)).isoformat() \
            if config.key_issued_at else ""
        sync.push_state({"mode": mode, "key_expires_on": expires}, now_kst().isoformat())
        mark_upload("success")
        sync.push_runs(store)
        if result.status in ("success", "partial"):
            store.set_state("supabase_pushed", result.started_at, now_kst().isoformat())
        store.set_state("last_supabase_error", "", now_kst().isoformat())
    except SupabaseError as exc:
        mark_upload("failed")
        store.set_state("last_supabase_error", "업로드 실패", now_kst().isoformat())
        try:
            sync.push_runs(store)
        except SupabaseError:
            pass  # 연결이 돌아오면 실행 이력을 다시 보낸다.
        notifier.send("장부 업로드 실패", "다음 수집 때 다시 올립니다.")
        return str(exc)
    try:
        pulled = sync.pull_costs_and_expenses(store)
        sync.pull_inventory_sale_costs(store)
        print(f"Supabase 내려받기: 원가 {pulled['product_costs']}줄, 비용 {pulled['expenses']}줄")
        store.set_state("last_pull_error", "", now_kst().isoformat())
        return None
    except SupabaseError as exc:
        store.set_state("last_pull_error", "원가·비용 내려받기 실패", now_kst().isoformat())
        notifier.send("장부 내려받기 실패", "원가·비용을 다음 수집 때 다시 받습니다.")
        return str(exc)


def send_summary_safely(config: Config, store: Store, notifier: Notifier, *, today: date, mode: str,
                        now: datetime | None = None) -> bool:
    """아침 요약. 어떤 이유로든 실패해도 수집 결과에는 영향을 주지 않는다."""
    try:
        sync = supabase(config) if config.supabase_configured else None
        return send_morning_summary(config, store, notifier, today=today, mode=mode, now=now, sync=sync)
    except Exception as exc:
        print(f"아침 요약 건너뜀: {exc}")
        return False


def run_collection(config: Config, notifier: Notifier, *, client=None, mode: str | None = None,
                   today: date | None = None, now: datetime | None = None,
                   period: tuple[date, date] | None = None) -> RunResult:
    """수집 한 번. 클라이언트를 만들 수 없으면(키 없음 등) CoupangError 를 그대로 올린다."""
    today = today or today_kst()
    if client is None:
        client, mode = make_client(config, today=today)
    store = Store(config.db_path)
    try:
        ip_lookup = current_public_ip if mode == "live" else None
        result = run_sync(config, client, store, notifier, today=today, mode=mode, ip_lookup=ip_lookup,
                          period=period)
        saved, fx_error = collect_fx(store, today, mode)   # 실패해도 기록만 남긴다
        print(fx_error or f"시장 환율 {saved}일치를 확인했어요.")
        if config.supabase_configured:
            sync_with_supabase(config, store, result, mode, notifier)
        if not period and mode == "live" and config.has_namhae_keys and config.namhae_order_numbers:
            _, message = collect_namhae(config, store)
            print(message)
        if not period and result.status in ("success", "partial"):   # 일부 실패도 요약에 적는다. 기간 재수집 때는 보내지 않는다
            send_summary_safely(config, store, notifier, today=today, mode=mode, now=now)
        if mode == "live":
            try:
                write_pc_orders(store, today, Path(config.db_path).with_name("pc-orders.json"))
            except Exception as exc:   # 잠정 금액 표시용이라 실패해도 수집은 성공으로 본다
                print(f"PC 장부용 주문 합계를 쓰지 못했습니다: {type(exc).__name__}")
        try:
            write_snapshot(store, today, mode, Path(config.snapshot_path), config.key_issued_at)
        except OSError as exc:   # 화면용 파일은 개발 편의용이라 실패해도 수집은 성공으로 본다
            print(f"화면용 파일을 쓰지 못했습니다: {exc}")
        return result
    finally:
        store.close()
