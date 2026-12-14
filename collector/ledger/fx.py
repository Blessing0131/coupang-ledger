"""위안 → 원 시장 환율을 하루 한 번 가져온다.

- 출처: Frankfurter(유럽중앙은행 공시 환율, 키 없음, 무료). 받기만 하고 장부 데이터는 보내지 않는다.
- 영업일 값만 있다. 주말·공휴일은 화면이 그 전 영업일 값을 쓴다(web/lib/unit-cost.ts).
- 하루 한 번만 묻는다. 처음에는 최근 30일을 한 번에 받고, 그다음부터는 마지막으로 받은 날 며칠 전부터 다시 받는다.
- 사이트가 멈춰도 수집은 실패로 두지 않는다(기록만 남김). 사용자는 장부 화면에서 직접 넣을 수 있다.
- 연습 모드는 인터넷에 연결하지 않고 190~200원 사이의 가짜 환율을 만든다.
- 장부 서버의 fx_daily 에는 source='market' 으로만 올린다. 사용자가 직접 넣은 'manual' 줄은 건드리지 않는다.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from typing import Callable

from .store import Store
from .timeutil import KST

FX_HOST = "https://api.frankfurter.dev"
BACKFILL_DAYS = 30
OVERLAP_DAYS = 5
TIMEOUT = 10.0


class FxError(Exception):
    pass


Opener = Callable[[str, float], bytes]


def _urlopen(url: str, timeout: float) -> bytes:
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "coupang-ledger"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def range_url(start: date, end: date) -> str:
    return f"{FX_HOST}/v1/{start.isoformat()}..{end.isoformat()}?base=CNY&symbols=KRW"


def parse_rates(payload: object) -> dict[str, float]:
    """Frankfurter 응답 → {날짜: 원/위안}. 기간 응답과 하루 응답 모두 읽는다. 이상한 값은 버린다."""
    if not isinstance(payload, dict) or not isinstance(payload.get("rates"), dict):
        raise FxError("환율 응답 형식이 예상과 달라요.")
    rates = payload["rates"]
    if "KRW" in rates and isinstance(payload.get("date"), str):   # /latest 형식
        rates = {payload["date"]: rates}
    result: dict[str, float] = {}
    for day, values in rates.items():
        try:
            date.fromisoformat(day)
        except (TypeError, ValueError):
            continue
        value = values.get("KRW") if isinstance(values, dict) else None
        if isinstance(value, (int, float)) and not isinstance(value, bool) and 50 <= value <= 1000:
            result[day] = round(float(value), 4)
    return result


def fetch_market_rates(start: date, end: date, opener: Opener | None = None) -> dict[str, float]:
    try:
        raw = (opener or _urlopen)(range_url(start, end), TIMEOUT)
        return parse_rates(json.loads(raw))
    except FxError:
        raise
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise FxError(f"시장 환율 사이트에 연결하지 못했어요 ({type(exc).__name__}).") from exc


def mock_rates(start: date, end: date) -> dict[str, float]:
    """연습용 가짜 환율. 같은 날은 늘 같은 값(190~200원), 주말은 비운다(실제처럼)."""
    result = {}
    day = start
    while day <= end:
        if day.weekday() < 5:
            result[day.isoformat()] = round(190 + (day.toordinal() * 37 % 100) / 10, 4)
        day += timedelta(days=1)
    return result


def collect_fx(store: Store, today: date, mode: str, opener: Opener | None = None) -> tuple[int, str | None]:
    """환율을 가져와 이 PC 장부에 저장한다. (저장한 날 수, 오류 문장)을 돌려주고 예외는 올리지 않는다.
    수집은 30분마다 돌지만 환율 사이트에는 하루 한 번만 묻는다(그날 이미 받았으면 건너뜀, 실패했으면 다음 수집 때 다시)."""
    if store.get_state(f"fx_fetched_on:{mode}") == today.isoformat():
        return 0, None
    latest = store.conn.execute(
        "SELECT max(day) FROM fx_daily WHERE provider = ?", ("mock" if mode == "mock" else "frankfurter",)).fetchone()[0]
    start = today - timedelta(days=BACKFILL_DAYS)
    if latest:
        start = max(start, date.fromisoformat(latest) - timedelta(days=OVERLAP_DAYS))
    stamp = datetime.now(KST).isoformat()
    try:
        if mode == "mock":
            rates, provider = mock_rates(start, today), "mock"
        else:
            rates, provider = fetch_market_rates(start, today, opener), "frankfurter"
    except Exception as exc:   # 환율 사이트 문제로 수집 전체를 멈추지 않는다
        message = str(exc) if isinstance(exc, FxError) else f"시장 환율을 가져오지 못했어요 ({type(exc).__name__})."
        store.set_state("last_fx_error", message, stamp)
        return 0, message
    saved = store.record_fx(rates, provider, stamp)
    store.set_state("last_fx_error", "", stamp)
    store.set_state(f"fx_fetched_on:{mode}", today.isoformat(), stamp)
    return saved, None
