"""동시 실행 막기와 로그 파일.

작업 스케줄러가 30분마다 돌리는 중에 사람이 직접 `run` 을 실행하면 두 수집이 겹칠 수 있다.
잠금 파일로 한 번에 하나만 돌게 한다. 수집기가 강제로 꺼져 잠금이 남으면 일정 시간 뒤 무시한다.
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path

STALE_SECONDS = 30 * 60
MAX_LOG_BYTES = 1_000_000


class AlreadyRunning(Exception):
    pass


class RunLock:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.fd: int | None = None

    def __enter__(self) -> "RunLock":
        try:
            self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            age = time.time() - self.path.stat().st_mtime
            if age < STALE_SECONDS:
                raise AlreadyRunning(f"다른 수집이 진행 중입니다({int(age)}초 전 시작). 이번 실행은 건너뜁니다.")
            self.path.unlink(missing_ok=True)   # 오래된 잠금은 강제 종료의 흔적
            self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(self.fd, str(os.getpid()).encode())
        return self

    def __exit__(self, *exc) -> None:
        if self.fd is not None:
            os.close(self.fd)
        self.path.unlink(missing_ok=True)


def redirect_output_to_log(path: str | Path) -> None:
    """창 없이(pythonw) 실행될 때 출력을 로그 파일로 보낸다. 1MB를 넘으면 한 칸 밀어 둔다."""
    log = Path(path)
    log.parent.mkdir(parents=True, exist_ok=True)
    if log.exists() and log.stat().st_size > MAX_LOG_BYTES:
        old = log.with_suffix(log.suffix + ".1")
        old.unlink(missing_ok=True)
        log.rename(old)
    stream = open(log, "a", encoding="utf-8", buffering=1)
    sys.stdout = stream
    sys.stderr = stream
    print(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} =====")
