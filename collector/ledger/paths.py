"""프로그램 파일 위치.

- 개발할 때(python -m ledger): collector 폴더에 .env, ledger.sqlite3, logs 를 둔다.
- 실행 파일(.exe)일 때: 프로그램 폴더는 바뀌거나 쓰기 금지일 수 있으므로
  %LOCALAPPDATA%\\CoupangLedger 에 설정과 데이터를 둔다.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "CoupangLedger"


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def app_home() -> Path:
    override = os.environ.get("LEDGER_HOME")
    if override:
        home = Path(override)
    elif is_frozen():
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        home = Path(base) / APP_NAME
    else:
        home = Path(__file__).resolve().parent.parent   # collector 폴더
    home.mkdir(parents=True, exist_ok=True)
    return home


def env_path() -> Path:
    return app_home() / ".env"


def log_path() -> Path:
    return app_home() / "logs" / "collector.log"


def launch_command() -> list[str]:
    """PC 켤 때 실행할 명령. 실행 파일이면 그 파일, 아니면 창 없는 파이썬으로 앱을 띄운다."""
    if is_frozen():
        return [sys.executable]
    exe = Path(sys.executable)
    pythonw = exe.with_name("pythonw.exe")
    script = Path(__file__).resolve().parent.parent / "ledger_app.pyw"   # 어느 폴더에서 실행돼도 동작
    return [str(pythonw if pythonw.exists() else exe), str(script)]
