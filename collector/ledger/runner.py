"""한 번의 수집 실행.

1. 실행 시작을 기록하고, 끝나지 않은 이전 실행이 있으면 알린다.
2. 최근 N일(기본 14일)을 다시 가져온다. PC가 꺼져 있던 기간도 이렇게 따라잡는다.
3. 장부 칸만 골라 덮어쓴다. 주문이 실패하면 이번 실행의 쓰기는 모두 취소한다.
   취소·반품·매출·지급은 응답이 예상과 다르면 그 부분만 건너뛰고 진단 파일을 남긴다.
4. 끝을 기록한다. 실패했을 때만 알린다.
"""

from __future__ import annotations

import json
import urllib.request
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Callable

from . import coverage, fetch, normalize
from .alerts import Notifier
from .config import Config
from .coupang_client import AuthError, CoupangError, PermanentError, RateLimitedError, TransientError
from .diagnose import error_summary, redact
from .store import Store
from .timeutil import KST, now_kst

KEY_LIFETIME_DAYS = 180
KEY_WARN_DAYS = 14


@dataclass
class RunResult:
    run_id: str
    status: str
    started_at: str = ""
    upload: str | None = None
    counts: dict = field(default_factory=dict)
    error: str | None = None
    warnings: list[str] = field(default_factory=list)


def key_expiry_warning(issued_at: date | None, today: date) -> str | None:
    if issued_at is None:
        return None
    expires = issued_at + timedelta(days=KEY_LIFETIME_DAYS)
    left = (expires - today).days
    if left < 0:
        return f"쿠팡 API 키가 {expires.isoformat()}에 만료됐습니다. WING에서 재발급하세요."
    if left <= KEY_WARN_DAYS:
        return f"쿠팡 API 키가 {left}일 뒤({expires.isoformat()}) 만료됩니다. WING에서 재발급하세요."
    return None


def current_public_ip(timeout: float = 5.0) -> str | None:
    try:
        with urllib.request.urlopen("https://api.ipify.org", timeout=timeout) as response:
            return response.read().decode("ascii").strip()
    except Exception:
        return None


def ip_warning(registered_ip: str, current_ip: str | None) -> str | None:
    if not registered_ip or not current_ip:
        return None
    registered = {ip.strip() for ip in registered_ip.split(",") if ip.strip()}
    if current_ip not in registered:
        return ("이 PC의 인터넷 주소(IP)가 바뀌었습니다. 수집기 설정 → 쿠팡 연결에서 지금 주소를 확인해 "
                "WING > 추가판매정보 > OPEN API 연동정보에 등록하세요.")
    return None


OPEN_CLAIM_DAYS = 90   # 끝나지 않은 반품을 다시 확인하는 최대 기간


class ResponseShapeError(CoupangError):
    """쿠팡 응답에 장부가 기대한 칸이 없다(필드 이름이 다름). 진단 파일을 남긴다."""


def _collect_section(table: str, label: str, load, to_rows, source: str, written_at: str,
                     diag_dir: Path, *, include_sample: bool = True) -> list[dict]:
    """한 부분을 가져와 장부 줄로 바꾼다. 응답 모양이 다르면 구매자 정보를 지운 견본을 남긴다."""
    try:
        raw = list(load())
    except PermanentError as exc:   # 경로가 틀렸거나 쿠팡이 요청을 거부
        _write_diagnostic(diag_dir, table, {"ok": False, "error": error_summary(exc)})
        raise
    try:
        result = [row for record in raw for row in to_rows(record, source, written_at)]
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        sample = {"sample": redact(raw[:3])} if include_sample else {}
        _write_diagnostic(diag_dir, table, {"ok": False, "error": error_summary(exc), **sample})
        raise ResponseShapeError(f"쿠팡 {label} 응답 형식이 예상과 달라요 ({error_summary(exc)})") from exc
    (diag_dir / f"{table}.json").unlink(missing_ok=True)   # 고쳐졌으면 예전 진단은 지운다
    return result


def _write_diagnostic(diag_dir: Path, table: str, payload: dict) -> None:
    try:
        diag_dir.mkdir(parents=True, exist_ok=True)
        payload = {"saved_at": now_kst().isoformat(), **payload}
        (diag_dir / f"{table}.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                                               encoding="utf-8")
    except OSError:
        pass


def explain_error(exc: Exception) -> str:
    if isinstance(exc, AuthError):
        return f"인증 실패: 키 만료 또는 IP 미등록을 확인하세요. ({exc})"
    if isinstance(exc, RateLimitedError):
        return f"쿠팡 호출 한도에 걸렸습니다. 다음 실행에서 다시 시도합니다. ({exc})"
    if isinstance(exc, TransientError):
        return f"쿠팡 쪽 일시 오류가 계속됐습니다. 다음 실행에서 다시 시도합니다. ({exc})"
    if isinstance(exc, ResponseShapeError):
        return f"{exc}. 개발자 확인이 필요합니다."
    if isinstance(exc, PermanentError):
        return f"요청 형식 오류입니다. 개발자 확인이 필요합니다. ({exc})"
    if isinstance(exc, CoupangError):
        return str(exc)
    return f"예상하지 못한 오류: {type(exc).__name__}: {exc}"


def alert_text(exc: Exception) -> str:
    """텔레그램·디스코드로 나가는 문장. 쿠팡이 돌려준 본문(업체코드·IP가 섞일 수 있음)은 PC에만 남긴다."""
    if isinstance(exc, AuthError):
        text = "인증 실패로 쿠팡 연결이 거부됐습니다. 키 만료 또는 IP 등록을 확인하세요."
    elif isinstance(exc, RateLimitedError):
        text = "쿠팡 호출 한도에 걸렸습니다. 다음 실행에서 다시 시도합니다."
    elif isinstance(exc, TransientError):
        text = "인터넷 또는 쿠팡 쪽 일시 오류입니다. 30분쯤 뒤부터 몇 번 더 시도합니다."
    elif isinstance(exc, ResponseShapeError):
        text = "쿠팡 응답 형식이 예상과 다릅니다. 개발자 확인이 필요합니다."
    else:
        text = f"수집을 마치지 못했습니다({type(exc).__name__})."
    return text + " 자세한 내용은 사무실 PC의 수집기 상태 창에서 보세요."


def error_kind(exc: Exception) -> str:
    """자동 재시도를 정하는 데 쓴다. 인증·호출 한도는 자주 다시 부르지 않는다."""
    for kind, group in (("auth", AuthError), ("limit", RateLimitedError), ("transient", TransientError)):
        if isinstance(exc, group):
            return kind
    return "other"


def run_sync(config: Config, client, store: Store, notifier: Notifier, *,
             today: date, mode: str,
             period: tuple[date, date] | None = None,
             ip_lookup: Callable[[], str | None] | None = None) -> RunResult:
    run_id = uuid.uuid4().hex
    if period and not period[0] <= period[1] <= today:
        raise ValueError("시작일과 종료일은 오늘까지 순서대로 입력해 주세요.")
    state_key = f"coverage:{mode}"
    sections_state = json.loads(store.get_state(state_key) or "{}")
    earliest = today - timedelta(days=config.initial_backfill_days)
    window_from, window_to = period or (today - timedelta(days=max(1, config.refetch_days)), today)

    def section_from(name: str) -> date:
        start = section_start(name)
        if period or name not in ("claims", "cancels"):
            return start
        # 반품은 접수일로만 조회된다. 끝나지 않은 접수가 있으면 그 접수일까지 다시 봐서 완료를 놓치지 않는다.
        opened = store.oldest_open_claim("mock" if mode == "mock" else "api", cancel=name == "cancels",
                                         since=today - timedelta(days=OPEN_CLAIM_DAYS))
        return min(start, opened) if opened else start

    def section_start(name: str) -> date:
        if period:
            return window_from
        item = sections_state.get(name, {})
        cursor = item.get("cursor")
        if not cursor and not sections_state:
            cursor = store.get_state(f"section_ok:{name}")
        try:
            # 정상 수집일보다 오래 쉰 PC도 마지막 성공 이후를 조회한다.
            if cursor:
                return min(window_from, date.fromisoformat(cursor))
            if item.get("failed"):
                return min(earliest, date.fromisoformat(item["failed"][0][0]))
        except ValueError:
            pass
        return earliest
    started = datetime.now(KST).isoformat()
    # 이번 실행에서 쓴 줄 표시. 마이크로초까지 넣어 실행끼리 겹치지 않게 한다.
    written_at = datetime.now(KST).isoformat()

    result = RunResult(run_id=run_id, status="running", started_at=written_at)

    for stale in store.mark_interrupted_runs(run_id, started):
        notifier.send("이전 수집이 중간에 멈췄습니다",
                      f"{stale['started_at']}에 시작한 수집이 끝나지 않았습니다. 이번 실행에서 다시 가져옵니다.")

    for warning in (key_expiry_warning(config.key_issued_at, today),
                    ip_warning(config.registered_ip, ip_lookup() if ip_lookup else None)):
        if warning:
            result.warnings.append(warning)
            notifier.send("확인이 필요합니다", warning)

    source = "mock" if mode == "mock" else "api"
    revenue_to = min(window_to, today - timedelta(days=1))
    diag_dir = Path(config.db_path).resolve().parent / "diagnostics"
    froms = {name: section_from(name) for name in ("orders", "claims", "cancels", "sales", "payouts")}
    if hasattr(client, "list_rocket_growth_orders"):
        froms["rocket_growth_orders"] = section_from("rocket_growth_orders")
    store.start_run(run_id, mode, written_at, min(froms.values()).isoformat(), window_to.isoformat())
    fee_rates: list[dict] = []

    def sale_rows_and_fee_rates(record: dict, src: str, at: str) -> list[dict]:
        fee_rates.extend(normalize.fee_rate_rows(record, src, at))
        return normalize.sale_rows(record, src, at)

    sections = [
        # (부분 이름, 쉬운 이름, 가져오기, 한 줄로 바꾸기, 꼭 필요한가)
        ("orders", "주문", lambda: fetch.iter_ordersheets(client, froms["orders"], window_to),
         normalize.order_rows, True),
        ("claims", "반품", lambda: fetch.iter_return_requests(client, froms["claims"], window_to),
         normalize.claim_rows, False),
        ("cancels", "즉시취소",
         lambda: fetch.iter_return_requests(client, froms["cancels"], window_to, cancel_type="CANCEL"),
         normalize.claim_rows, False),
        ("sales", "매출", lambda: fetch.iter_revenue_history(client, froms["sales"], revenue_to, today=today),
         sale_rows_and_fee_rates, False),
        ("payouts", "지급", lambda: fetch.iter_settlements(client, froms["payouts"], window_to),
         lambda record, src, at: [normalize.payout_row(record, src, at)], False),
        ("growth_stock", "로켓그로스 재고", lambda: fetch.iter_rg_inventory(client),
         lambda record, src, at: [normalize.rg_inventory_row(record, src, at)], False),
    ]
    # 여러 부분이 한 표에 들어간다: 즉시취소 → 취소·반품, 로켓그로스 재고 → rg_inventory
    table_of = {"cancels": "claims", "growth_stock": "rg_inventory"}
    # 로켓그로스를 쓰지 않는 판매자는 이 API가 권한 오류(401/403)로 거절될 수 있다.
    # 키·IP 문제라면 앞의 주문 부분에서 먼저 실패하므로, 여기서는 이 부분만 건너뛴다.
    growth_sections = {"growth_stock"}
    # 있으면 좋은 부분: 쿠팡 일시 오류(5xx)·호출 한도(429)여도 실행 전체를 실패로 두거나 주문을 되돌리지 않는다.
    # 기록만 남기고 다음 수집 때 다시 가져온다. 핵심 부분(주문·반품·즉시취소·매출·지급)은 지금처럼 실행 전체를 다시 한다.
    optional_sections = {"growth_stock"}
    rows: dict[str, list[dict]] = {}
    succeeded: list[str] = []
    problems: list[str] = []
    optional_problems: list[str] = []   # 현재 재고처럼 장부 금액과 무관한 부분: 기록만 하고 실행은 성공으로 둔다
    def record_sections(stamp, completed):
        for section, start in froms.items():
            end = revenue_to if section == "sales" else window_to
            if section == "payouts":
                start = start.replace(day=1)
                end = min(today, (end.replace(day=1) + timedelta(days=32)).replace(day=1) - timedelta(days=1))
            coverage.record(sections_state, section, start, end, stamp, section in completed, bool(period))
        store.set_state(state_key, json.dumps(sections_state), stamp, commit=False)
        return {"sections": sections_state, "replay": bool(period)}

    try:
        for name, label, load, to_rows, required in sections:
            if period and name == "growth_stock":
                continue  # 현재 재고는 과거로 조회할 수 없다
            try:
                rows[name] = _collect_section(name, label, load, to_rows, source, written_at, diag_dir)
                succeeded.append(name)
            except AuthError as exc:
                if name not in growth_sections:
                    raise   # 키·IP 문제는 모든 부분에 해당하므로 실행 전체를 실패로 둔다
                problems.append(f"{label}(권한 없음)")
                rows[name] = []
                print(f"{label} 건너뜀: 로켓그로스 API 권한이 없어요 ({exc})")
                continue
            except (TransientError, RateLimitedError) as exc:
                if name not in optional_sections:
                    raise   # 인터넷·호출 한도 문제는 다음 실행에서 다시 한다
                problems.append(f"{label}(쿠팡 일시 오류)")
                optional_problems.append(problems[-1])
                rows[name] = []
                print(f"{label} 건너뜀: 쿠팡 일시 오류, 다음 수집 때 다시 가져와요 ({exc})")
                continue
            except Exception as exc:
                if required:
                    raise
                # 발주서 외 경로는 첫 실제 연결 전까지 미검증이다. 주문은 살리고 이 부분만 건너뛴다.
                problems.append(label)
                rows[name] = []
                print(f"{label} 건너뜀: {exc}")

        counts: dict[str, int] = {}
        if hasattr(client, "list_rocket_growth_orders"):
            label = "로켓그로스 주문"
            try:
                growth_rows = _collect_section(
                    "rocket_growth_orders", label,
                    lambda: fetch.iter_rocket_growth_orders(client, section_from("rocket_growth_orders"), window_to),
                    lambda record, _source, at: normalize.rocket_growth_order_rows(
                        record, at, "mock_rocket_growth" if mode == "mock" else "rocket_growth_api"),
                    source, written_at, diag_dir, include_sample=False,
                )
                growth_rows = list({row["order_item_key"]: row for row in growth_rows}.values())
                rows["orders"].extend(growth_rows)
                counts["rocket_growth_orders"] = len(growth_rows)
                succeeded.append("rocket_growth_orders")
            except (CoupangError, ValueError) as exc:
                counts["rocket_growth_failed"] = 1
                problems.append(f"{label}(권한 없음)" if isinstance(exc, AuthError) else label)
                print(f"{label} 건너뜀: {exc}")
        for name, section_rows in rows.items():
            target = table_of.get(name, name)
            counts[target] = counts.get(target, 0) + store.upsert(target, section_rows)
        if "sales" in succeeded and fee_rates:
            counts["option_fee_rates"] = store.record_fee_rates(fee_rates)
        store.touch_products(rows["orders"] + rows["sales"], today.isoformat())
        stamp = now_kst().isoformat()
        counts.update(record_sections(stamp, succeeded))
        store.set_state("section_problems", ", ".join(problems), stamp, commit=False)
    except Exception as exc:
        store.conn.rollback()
        message = explain_error(exc)
        sections_state = json.loads(store.get_state(state_key) or "{}")
        result.counts = {**record_sections(now_kst().isoformat(), set()), "error_kind": error_kind(exc)}
        store.finish_run(run_id, now_kst().isoformat(), "failed", counts=result.counts, error=message)
        notifier.send("수집 실패", alert_text(exc))
        result.status = "failed"
        result.error = message
        return result

    result.status = "partial" if any(p not in optional_problems for p in problems) else "success"
    result.error = ", ".join(problems) or None
    store.finish_run(run_id, now_kst().isoformat(), result.status, counts=counts, error=result.error)
    if problems:
        warning = f"{', '.join(problems)} 정보는 가져오지 못했어요. 판매자배송 주문은 가져왔어요."
        result.warnings.append(warning)
        notifier.send("일부 정보를 가져오지 못했습니다", warning)
    result.counts = counts
    return result
