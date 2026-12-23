"""트레이 아이콘 색과 상태 창 문장을 정한다. 컴퓨터를 잘 모르는 사람이 읽는다고 생각하고 쓴다.

색: green(정상) · blue(가져오는 중) · yellow(곧 확인 필요) · red(문제) · gray(아직 설정 전)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from .config import Config
from .runner import KEY_LIFETIME_DAYS, KEY_WARN_DAYS
from .store import Store

STALE_HOURS = 3   # 이 시간 넘게 성공이 없으면 노랑


@dataclass
class Status:
    level: str
    title: str
    detail: str
    last_success: datetime | None = None
    tips: list[str] = field(default_factory=list)

    @property
    def tooltip(self) -> str:
        when = f" · 마지막 수집 {self.last_success:%m/%d %H:%M}" if self.last_success else ""
        return f"쿠팡 장부 · {self.title}{when}"[:120]   # Windows 트레이 글자 수 제한


def helper(config: Config) -> str:
    return config.helper_name or "개발자"


def explain_error(error: str, config: Config) -> tuple[str, str]:
    """수집기 오류 문장 → (제목, 할 일)"""
    e = error or ""
    ask = f"[문제 해결 정보 복사]를 눌러 {helper(config)}에게 카톡으로 보내 주세요."
    if "인증 실패" in e or "401" in e or "403" in e:
        return ("쿠팡 연결이 거부됐어요",
                "쿠팡 키가 만료됐거나 이 PC의 인터넷 주소(IP)가 바뀌었을 수 있어요. "
                "설정 → 쿠팡 연결에서 [연결 테스트]를 눌러 보세요. 그래도 안 되면 " + ask)
    if "연결 실패" in e or "일시 오류" in e or "URLError" in e:
        return ("인터넷 연결을 확인해 주세요",
                "인터넷이 끊겼거나 쿠팡이 잠시 응답하지 않았어요. 다음 수집 때 자동으로 다시 시도해요.")
    if "호출 한도" in e:
        return ("쿠팡이 잠시 쉬라고 했어요", "다음 수집 때 자동으로 다시 시도해요. 할 일은 없어요.")
    if "응답 형식" in e:
        return ("쿠팡 응답이 예상과 달라요", "프로그램을 고쳐야 해요. " + ask)
    if "Key" in e and "없습니다" in e:
        return ("쿠팡 키가 입력되지 않았어요", "설정 → 쿠팡 연결에서 키를 입력해 주세요.")
    return ("수집 중 문제가 생겼어요", ask)


def evaluate(store: Store, config: Config, now: datetime, *, running: bool = False,
             today: date | None = None) -> Status:
    today = today or now.date()
    last_ok = store.last_success()
    last_success = datetime.fromisoformat(last_ok["finished_at"]) if last_ok else None
    runs = store.recent_runs(1)
    latest = runs[0] if runs else None

    if running:
        return Status("blue", "쿠팡에서 가져오는 중이에요", "잠시만 기다려 주세요. 보통 1분 안에 끝나요.",
                      last_success)

    if config.mode != "mock" and not config.has_coupang_keys:
        return Status("gray", "쿠팡 연결 전이에요",
                      "설정 → 쿠팡 연결에서 쿠팡 키를 입력해 주세요.", last_success)

    if latest is not None and latest["status"] == "failed":
        title, todo = explain_error(latest["error"] or "", config)
        return Status("red", title, todo, last_success)

    tips: list[str] = []
    level, title, detail = "green", "정상이에요", "장부가 최신 상태예요. 할 일은 없어요."

    if latest is None:
        level, title, detail = "gray", "아직 한 번도 가져오지 않았어요", "[지금 가져오기]를 눌러 보세요."

    supabase_error = store.get_state("last_supabase_error")
    if supabase_error:
        level, title = "yellow", "휴대폰 장부에 올리지 못했어요"
        detail = "이 PC에는 저장됐어요. 인터넷을 확인해 주세요. 다음 수집 때 다시 올려요."

    if store.get_state("last_pull_error") and level == "green":
        level, title, detail = "yellow", "원가·비용 내려받기 실패", "다음 수집 때 다시 받아요."
    problems = store.get_state("section_problems")
    if problems and level == "green":
        level, title = "yellow", "일부 정보를 가져오지 못하고 있어요"
        temporary = all("일시 오류" in p or "서버 오류" in p for p in problems.split(", ") if p)
        if temporary:   # 쿠팡·장부 서버가 잠시 멈춘 것: 다음 수집 때 다시 한다
            detail = f"주문은 정상이에요. {problems} 때문에 이번에 빠졌어요. 다음 수집 때 다시 가져와요."
        else:
            detail = (f"주문은 정상이에요. {problems} 정보는 프로그램을 고쳐야 해요. "
                      f"[문제 해결 정보 복사]를 눌러 {helper(config)}에게 카톡으로 보내 주세요.")

    if config.key_issued_at and config.mode != "mock":
        expires = config.key_issued_at + timedelta(days=KEY_LIFETIME_DAYS)
        left = (expires - today).days
        if left < 0:
            return Status("red", "쿠팡 키가 만료됐어요",
                          f"WING에서 키를 다시 발급받아 설정 → 쿠팡 연결에 넣어 주세요. "
                          f"모르겠으면 {helper(config)}에게 알려 주세요.", last_success)
        if left <= KEY_WARN_DAYS:
            level = "yellow"
            title = f"쿠팡 키가 {left}일 뒤 만료돼요"
            detail = (f"{expires:%m월 %d일} 전에 WING에서 키를 다시 발급받아 설정에 넣어 주세요. "
                      f"모르겠으면 {helper(config)}에게 알려 주세요.")

    if last_success and level == "green":
        hours = (now - last_success).total_seconds() / 3600
        if hours > max(STALE_HOURS, config.collect_every_minutes / 60 + 1):
            level = "yellow"
            title = "한동안 가져오지 못했어요"
            detail = f"마지막 성공이 {int(hours)}시간 전이에요. [지금 가져오기]를 눌러 보세요."

    fx_error = store.get_state("last_fx_error")
    if fx_error and config.mode != "mock":
        tips.append(f"환율: {fx_error} 장부의 매입·환율에서 직접 넣을 수 있어요.")
    if config.morning_summary_enabled:
        summary_error = store.get_state("last_summary_error")
        sent_on = store.get_state("last_summary_on")
        if summary_error:
            tips.append(f"아침 요약을 보내지 못했어요: {summary_error}")
        elif sent_on:
            tips.append(f"아침 요약: 마지막으로 {sent_on[5:7]}/{sent_on[8:10]}에 보냈어요.")
        else:
            tips.append(f"아침 요약: {config.morning_summary_hour}시 이후 첫 수집 때 보내요.")

    if config.mode == "mock":
        tips.append("지금은 연습용 가짜 데이터예요.")
    return Status(level, title, detail, last_success, tips)


def next_run_at(last_attempt: datetime | None, every_minutes: int, now: datetime) -> datetime:
    if last_attempt is None:
        return now
    return max(now, last_attempt + timedelta(minutes=every_minutes))
