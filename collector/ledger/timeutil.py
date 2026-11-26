"""시간은 모두 한국 시간(KST, UTC+9) 기준으로 저장하고 보여준다."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

KST = timezone(timedelta(hours=9), name="KST")


def now_kst() -> datetime:
    return datetime.now(KST).replace(microsecond=0)


def today_kst() -> date:
    return now_kst().date()


def to_kst_iso(value: str | datetime) -> str:
    """쿠팡 응답의 시각 문자열을 한국 시간 ISO 문자열로 바꾼다.

    시간대 표시가 없으면 이미 한국 시간이라고 본다.
    """
    if isinstance(value, str):
        text = value.replace("Z", "+00:00")
        parsed = datetime.fromisoformat(text)
    else:
        parsed = value
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=KST)
    return parsed.astimezone(KST).replace(microsecond=0).isoformat()
