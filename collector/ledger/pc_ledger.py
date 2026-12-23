"""기존 PC 장부를 열거나 같은 소스 폴더의 Windows 실행 파일을 시작한다."""

from __future__ import annotations

import os
import webbrowser
from contextlib import closing
from http.client import HTTPConnection, HTTPException
from pathlib import Path

from . import paths

_PORT = 49273
_URL = f"http://127.0.0.1:{_PORT}/"


def _source_launcher() -> Path | None:
    # 실행 파일 설치 시에는 임의의 주변 폴더, 현재 폴더나 설정 경로에서 프로그램을 찾지 않는다.
    if paths.is_frozen() or os.name != "nt":
        return None
    launcher = Path(__file__).resolve().parents[2] / "web" / "PC-Ledger.cmd"
    if launcher.is_file() and launcher.resolve() == launcher:
        return launcher
    return None


def open_pc_ledger() -> str | None:
    """성공하면 None, 열지 못하면 화면에 보여 줄 안내를 반환한다."""
    try:
        # 프록시, 리디렉션, 개인 자료가 담긴 API를 사용하지 않는다.
        with closing(HTTPConnection("127.0.0.1", _PORT, timeout=1)) as conn:
            conn.request("GET", "/")
            page = conn.getresponse()
            if (page.status != 200 or page.headers.get_content_type() != "text/html"
                    or "<title>쿠팡 장부 · PC</title>".encode() not in page.read(1024)):
                return "다른 프로그램이 PC 장부 주소를 쓰고 있어요. 먼저 그 프로그램을 닫아 주세요."
    except ConnectionRefusedError:
        try:
            launcher = _source_launcher()
            if launcher is None:
                return "PC 장부 폴더에서 PC-Ledger.cmd를 먼저 실행해 주세요. 그다음 여기서 다시 열 수 있어요."
            os.startfile(str(launcher), cwd=str(launcher.parent))
            return None
        except OSError:
            return "PC 장부를 열 수 없어요. PC 장부 폴더에서 PC-Ledger.cmd를 실행해 주세요."
    except (OSError, HTTPException):
        return "PC 장부가 응답하지 않아요. 잠시 뒤 다시 열어 주세요."

    if not webbrowser.open(_URL):
        return f"인터넷 창에 이 주소를 입력해 주세요. {_URL}"
    return None
