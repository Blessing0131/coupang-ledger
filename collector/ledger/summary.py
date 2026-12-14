"""아침 요약("하루 요약"): 어제 주문과 '입력이 필요해요' 목록을 디스코드·텔레그램으로 하루 한 번 보낸다.

- 켜는 조건: 알림(디스코드·텔레그램)이 설정돼 있고 MORNING_SUMMARY_HOUR 가 off 가 아닐 때(기본 8시).
- 보내는 때: 그날 정해진 시각 이후 처음 성공한 수집이 끝난 직후. 같은 날 두 번 보내지 않는다(app_state last_summary_on).
- 요약이 실패해도 수집은 실패로 두지 않는다(오류는 last_summary_error 에 남기고 트레이 상태에 보여 준다).
- 입력이 필요해요 목록은 web/lib/attention.ts 중 수집기가 확인할 수 있는 것만 같은 기준으로 옮겼다.
  Wing 판매 파일·광고비 자료는 장부 서버(daily_reports)를 읽어야 해서 서버 설정이 없거나 읽지 못하면 그 줄만 뺀다.
- 구매자 정보는 다루지 않는다. 주문 수와 금액만 쓴다.
"""

from __future__ import annotations

import sys
from datetime import date, datetime, timedelta

from .alerts import Notifier
from .config import Config
from .runner import KEY_LIFETIME_DAYS, KEY_WARN_DAYS
from .store import Store
from .supabase_sync import SupabaseError, SupabaseSync
from .timeutil import now_kst, to_kst_iso

LOOKBACK_DAYS = 14   # web/lib/attention.ts 의 LOOKBACK_DAYS 와 같다
WING_SOURCES = {"wing_products", "wing_seller", "wing_growth", "wing_summary"}
AD_SOURCES = {"ads_growth", "ads_archive", "ads_pa", "ads_nca"}
MAX_ATTEMPTS = 3   # 보내지 못하면 다음 수집 때 다시 보내되 하루 세 번까지만
WEEKDAYS = "월화수목금토일"


def _is_growth(source: str) -> bool:
    return source.endswith("rocket_growth") or source == "rocket_growth_api"


def order_stats(store: Store, first_day: date, mode: str) -> dict[str, dict[str, dict]]:
    """{날짜: {'seller'|'growth': {'orders': 주문 수, 'amount': 주문금액}}}. 연습·실제 자료는 섞지 않는다."""
    lower = (first_day - timedelta(days=1)).isoformat()
    seen: dict[str, dict[str, set]] = {}
    amounts: dict[str, dict[str, int]] = {}
    for row in store.conn.execute(
        "SELECT order_id, ordered_at, source, order_amount FROM orders WHERE ordered_at >= ? "
        "AND source IN ('api', 'mock', 'rocket_growth_api', 'mock_rocket_growth')", (lower,),
    ):
        if row["source"].startswith("mock") != (mode == "mock"):
            continue
        day = to_kst_iso(row["ordered_at"])[:10]
        if day < first_day.isoformat():
            continue
        channel = "growth" if _is_growth(row["source"]) else "seller"
        seen.setdefault(day, {}).setdefault(channel, set()).add(row["order_id"])
        amounts.setdefault(day, {}).setdefault(channel, 0)
        amounts[day][channel] += int(row["order_amount"])
    return {day: {channel: {"orders": len(ids), "amount": amounts[day][channel]}
                  for channel, ids in channels.items()} for day, channels in seen.items()}


def _short_days(days: list[str]) -> str:
    shown = ", ".join(f"{int(d[5:7])}/{int(d[8:10])}" for d in days[:3])
    return f"{shown} 외 {len(days) - 3}일" if len(days) > 3 else shown


def read_daily_reports(sync: SupabaseSync, first_day: date) -> list[dict] | None:
    """최근 일별 자료의 (날짜, 종류). 읽을 수 없으면(표가 없거나 연결 실패) None 이라 그 줄들을 뺀다."""
    try:
        rows = sync.select_all("daily_reports", "report_date,source",
                               filters={"report_date": f"gte.{first_day.isoformat()}"})
    except SupabaseError:
        return None
    return [r for r in rows if str(r.get("report_date", ""))[:10] >= first_day.isoformat()]


def attention_lines(config: Config, store: Store, today: date, mode: str, now: datetime,
                    stats: dict, reports: list[dict] | None) -> list[str]:
    """'입력이 필요해요' 줄들. 위쪽이 급한 것."""
    lines: list[str] = []
    live = mode != "mock"

    if live and config.key_issued_at:
        expires = config.key_issued_at + timedelta(days=KEY_LIFETIME_DAYS)
        left = (expires - today).days
        if left < 0:
            lines.append("쿠팡 API 키가 만료됐어요. Wing에서 키를 다시 발급해 주세요.")
        elif left <= KEY_WARN_DAYS:
            lines.append(f"쿠팡 API 키가 {left}일 뒤 만료돼요(D-{left}). Wing에서 키를 다시 발급해 주세요.")

    failed = store.conn.execute(
        "SELECT count(*) FROM sync_runs WHERE mode = ? AND status IN ('failed', 'interrupted') AND started_at >= ?",
        (mode, (now - timedelta(hours=24)).isoformat())).fetchone()[0]
    if failed:
        lines.append(f"최근 24시간 동안 수집이 {failed}번 실패했어요. 지금은 정상이에요.")
    problems = store.get_state("section_problems")
    if problems:
        lines.append(f"가져오지 못한 정보가 있어요: {problems}")
    if store.get_state("last_supabase_error"):
        lines.append("장부 서버에 올리지 못했어요. 인터넷을 확인해 주세요.")
    if live and store.get_state("last_fx_error"):
        lines.append("오늘 환율을 가져오지 못했어요. 장부의 매입·환율에서 직접 넣을 수 있어요.")

    if reports is not None:
        yesterday = today - timedelta(days=1)
        start = today - timedelta(days=LOOKBACK_DAYS)
        recent = [(start + timedelta(days=i)).isoformat() for i in range(LOOKBACK_DAYS)
                  if start + timedelta(days=i) <= yesterday]
        has = {(str(r["report_date"])[:10], r["source"]) for r in reports}

        def covered(day: str, sources: set[str]) -> bool:
            return any((day, source) in has for source in sources)

        sold = set(stats)
        no_wing = [d for d in recent if d in sold and not covered(d, WING_SOURCES)]
        if no_wing:
            lines.append(f"Wing 판매 파일이 없는 날 {len(no_wing)}일 ({_short_days(no_wing)})")
        no_ads = [d for d in recent if not covered(d, AD_SOURCES)]
        if no_ads:
            lines.append(f"광고비 자료가 없는 날 {len(no_ads)}일 ({_short_days(no_ads)})")
    return lines


def build_summary(config: Config, store: Store, today: date, mode: str, now: datetime,
                  reports: list[dict] | None) -> tuple[str, str]:
    """(제목, 본문). 어제 기준."""
    yesterday = today - timedelta(days=1)
    first = today - timedelta(days=LOOKBACK_DAYS + 1)
    stats = order_stats(store, first, mode)
    day = stats.get(yesterday.isoformat(), {})

    title = f"어제({yesterday.month}/{yesterday.day} {WEEKDAYS[yesterday.weekday()]}) 요약"
    body: list[str] = []
    if day:
        total_orders = total_amount = 0
        for channel, label in (("seller", "판매자배송"), ("growth", "로켓그로스")):
            item = day.get(channel)
            if item:
                body.append(f"{label} 주문 {item['orders']:,}건 · {item['amount']:,}원")
                total_orders += item["orders"]
                total_amount += item["amount"]
        if len(day) > 1:
            body.append(f"합계 {total_orders:,}건 · {total_amount:,}원")
    else:
        body.append("어제는 들어온 주문이 없어요.")

    todo = attention_lines(config, store, today, mode, now, stats, reports)
    body.append("")
    if todo:
        body.append("입력이 필요해요")
        body.extend(f"- {line}" for line in todo)
    else:
        body.append("입력이 필요한 것은 없어요.")
    if config.web_url:
        body.append("")
        body.append(f"장부: {config.web_url}")
    if mode == "mock":
        title = f"[연습] {title}"
    return title, "\n".join(body)


def summary_due(config: Config, store: Store, today: date, now: datetime) -> bool:
    if not config.morning_summary_enabled or config.morning_summary_hour is None:
        return False
    if now.hour < config.morning_summary_hour:
        return False
    if store.get_state("last_summary_on") == today.isoformat():
        return False
    attempts = (store.get_state("summary_attempts") or "").split(":")
    if len(attempts) == 2 and attempts[0] == today.isoformat() and int(attempts[1] or 0) >= MAX_ATTEMPTS:
        return False
    return True


def send_morning_summary(config: Config, store: Store, notifier: Notifier, *, today: date, mode: str,
                         now: datetime | None = None, sync: SupabaseSync | None = None) -> bool:
    """하루 요약을 (때가 됐으면) 한 번 보낸다. 보냈으면 True. 어떤 오류도 밖으로 올리지 않는다."""
    now = now or now_kst()
    stamp = now_kst().isoformat()
    try:
        if not summary_due(config, store, today, now):
            return False
        reports = None
        if sync is not None:
            reports = read_daily_reports(sync, today - timedelta(days=LOOKBACK_DAYS))
        title, message = build_summary(config, store, today, mode, now, reports)
        attempts = (store.get_state("summary_attempts") or "").split(":")
        count = int(attempts[1] or 0) if len(attempts) == 2 and attempts[0] == today.isoformat() else 0
        store.set_state("summary_attempts", f"{today.isoformat()}:{count + 1}", stamp)
        if not notifier.send_summary(title, message):
            raise RuntimeError("알림을 보내지 못했어요. 디스코드·텔레그램 설정을 확인해 주세요.")
        store.set_state("last_summary_on", today.isoformat(), stamp)
        store.set_state("last_summary_error", "", stamp)
        return True
    except Exception as exc:   # 요약이 실패해도 수집은 성공으로 둔다
        message = str(exc)[:200] or type(exc).__name__
        print(f"아침 요약을 보내지 못했어요: {message}", file=sys.stderr)
        try:
            store.set_state("last_summary_error", message, stamp)
        except Exception:
            pass
        return False
