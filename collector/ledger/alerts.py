"""실패 알림. 정상 실행에는 알리지 않는다(매번 오는 알림은 결국 무시되기 때문)."""

from __future__ import annotations

import json
import sys
import urllib.parse
import urllib.request

from .config import Config


class Notifier:
    def __init__(self, config: Config) -> None:
        self.config = config
        self.sent: list[str] = []

    def send(self, title: str, message: str) -> None:
        text = f"[쿠팡 장부] {title}\n{message}"
        self.sent.append(text)
        print(text, file=sys.stderr)
        if self.config.discord_webhook:
            self._post_json(self.config.discord_webhook, {"content": text})
        if self.config.telegram_bot_token and self.config.telegram_chat_id:
            url = f"https://api.telegram.org/bot{self.config.telegram_bot_token}/sendMessage"
            self._post_json(url, {"chat_id": self.config.telegram_chat_id, "text": text})

    def send_summary(self, title: str, message: str) -> bool:
        """아침 요약처럼 사용자가 켜 둔 정기 알림. 실패 알림을 조용히 하는 규칙(AppNotifier)과 상관없이
        설정된 채널로 실제로 보낸다. 한 곳이라도 보냈으면 True."""
        text = f"[쿠팡 장부] {title}\n{message}"
        print(text, file=sys.stderr)
        sent = False
        if self.config.discord_webhook:
            sent = self._post_json(self.config.discord_webhook, {"content": text}) or sent
        if self.config.telegram_bot_token and self.config.telegram_chat_id:
            url = f"https://api.telegram.org/bot{self.config.telegram_bot_token}/sendMessage"
            sent = self._post_json(url, {"chat_id": self.config.telegram_chat_id, "text": text}) or sent
        return sent

    @staticmethod
    def _post_json(url: str, payload: dict) -> bool:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(url, data=data, method="POST",
                                         headers={"Content-Type": "application/json"})
        try:
            urllib.request.urlopen(request, timeout=10).close()
            return True
        except Exception as exc:  # 알림 실패가 수집을 막지 않게 한다
            host = urllib.parse.urlparse(url).netloc
            print(f"알림 전송 실패({host}): {exc}", file=sys.stderr)
            return False


class MemoryNotifier(Notifier):
    """테스트용: 외부로 보내지 않고 모아 두기만 한다."""

    def __init__(self) -> None:
        self.sent = []

    def send(self, title: str, message: str) -> None:
        self.sent.append(f"{title}: {message}")

    def send_summary(self, title: str, message: str) -> bool:
        self.sent.append(f"{title}: {message}")
        return True
