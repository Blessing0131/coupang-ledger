"""설정 읽기. .env 파일과 환경 변수를 합친다(환경 변수가 우선)."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path


def load_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def collection_minutes(value: str) -> int:
    try:
        minutes = int(value)
    except ValueError:
        return 720
    return minutes if minutes >= 360 else 720


def parse_summary_hour(value: str) -> int | None:
    """MORNING_SUMMARY_HOUR: 비우면 8시, off·끔이면 끄기, 0~23이면 그 시각. 이상한 값은 8시로 본다."""
    text = value.strip().lower()
    if text in ("off", "no", "false", "끔", "끄기", "-1"):
        return None
    try:
        hour = int(text) if text else 8
    except ValueError:
        return 8
    return hour if 0 <= hour <= 23 else 8


def split_order_numbers(value: str) -> tuple[str, ...]:
    return tuple(dict.fromkeys(number for number in re.split(r"[,\s]+", value) if number))


@dataclass(frozen=True)
class Config:
    mode: str = "mock"
    db_path: str = "ledger.sqlite3"
    refetch_days: int = 14
    initial_backfill_days: int = 90
    snapshot_path: str = "../web/data/snapshot.json"
    vendor_id: str = ""
    access_key: str = ""
    secret_key: str = ""
    registered_ip: str = ""
    key_issued_at: date | None = None
    supabase_url: str = ""
    supabase_secret_key: str = ""
    collect_every_minutes: int = 720
    helper_name: str = ""
    web_url: str = ""
    discord_webhook: str = ""
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    namhae_member_id: str = ""
    namhae_api_key: str = ""
    namhae_order_numbers: tuple[str, ...] = ()
    morning_summary_hour: int | None = 8   # 아침 요약을 보내기 시작하는 시(한국 시간). None 이면 끔

    @property
    def alert_configured(self) -> bool:
        """디스코드나 텔레그램 중 하나라도 설정돼 있는가. 아침 요약은 알림이 설정됐을 때만 켜진다."""
        return bool(self.discord_webhook or (self.telegram_bot_token and self.telegram_chat_id))

    @property
    def morning_summary_enabled(self) -> bool:
        return self.morning_summary_hour is not None and self.alert_configured

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_secret_key)

    @property
    def has_coupang_keys(self) -> bool:
        return bool(self.vendor_id and self.access_key and self.secret_key)

    @property
    def has_namhae_keys(self) -> bool:
        return bool(self.namhae_member_id and self.namhae_api_key)


def load_config(env_path: str | Path = ".env") -> Config:
    file_values = load_env_file(Path(env_path))

    def get(name: str, default: str = "") -> str:
        return os.environ.get(name, file_values.get(name, default))

    issued = get("KEY_ISSUED_AT")
    return Config(
        mode=get("LEDGER_MODE", "mock").lower(),
        db_path=get("LEDGER_DB_PATH", "ledger.sqlite3"),
        refetch_days=int(get("REFETCH_DAYS", "14") or 14),
        initial_backfill_days=int(get("INITIAL_BACKFILL_DAYS", "90") or 90),
        snapshot_path=get("SNAPSHOT_PATH", "../web/data/snapshot.json"),
        vendor_id=get("COUPANG_VENDOR_ID"),
        access_key=get("COUPANG_ACCESS_KEY"),
        secret_key=get("COUPANG_SECRET_KEY"),
        registered_ip=get("REGISTERED_IP"),
        key_issued_at=date.fromisoformat(issued) if issued else None,
        supabase_url=get("SUPABASE_URL").removesuffix("/").removesuffix("/rest/v1"),
        supabase_secret_key=get("SUPABASE_SECRET_KEY"),
        collect_every_minutes=collection_minutes(get("COLLECT_EVERY_MINUTES")),
        helper_name=get("HELPER_NAME"),
        web_url=get("LEDGER_WEB_URL"),
        discord_webhook=get("ALERT_DISCORD_WEBHOOK"),
        telegram_bot_token=get("ALERT_TELEGRAM_BOT_TOKEN"),
        telegram_chat_id=get("ALERT_TELEGRAM_CHAT_ID"),
        namhae_member_id=get("NAMHAE_MEMBER_ID").strip(),
        namhae_api_key=get("NAMHAE_API_KEY").strip(),
        namhae_order_numbers=split_order_numbers(get("NAMHAE_ORDER_NUMBERS")),
        morning_summary_hour=parse_summary_hour(get("MORNING_SUMMARY_HOUR", "8")),
    )
