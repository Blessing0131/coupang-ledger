"""설정 창의 버튼들이 하는 일: 연결 테스트, 연습 데이터 지우기, 자동 실행, 문제 해결 정보."""

from __future__ import annotations

import json
import platform
import sys
from datetime import timedelta
from pathlib import Path

from . import BUILD, __version__
from .config import Config
from .coupang_client import (AuthError, CoupangClient, CoupangError, PermanentError, RateLimitedError,
                             TransientError)
from .mock_coupang import PRODUCTS
from .store import Store
from .supabase_sync import SupabaseError, SupabaseSync
from .timeutil import today_kst

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE = "CoupangLedger"


# ---------- 쿠팡 연결 테스트 ----------

def test_coupang(config: Config, client: CoupangClient | None = None) -> tuple[bool, str]:
    """어제 주문 목록을 한 번만 조회해 본다(읽기만 함). 결과를 쉬운 말로 돌려준다."""
    if not config.has_coupang_keys:
        return False, "업체코드, Access Key, Secret Key를 모두 입력해 주세요."
    try:
        client = client or CoupangClient(config.vendor_id, config.access_key, config.secret_key)
        day = today_kst() - timedelta(days=1)
        client.list_ordersheets(day, day, "ACCEPT")
        return True, "성공했어요! 쿠팡과 연결됐어요."
    except AuthError as exc:
        return False, ("쿠팡이 연결을 거부했어요. 아래 두 가지를 확인해 주세요.\n"
                       "1) WING에 등록한 IP가 이 PC의 인터넷 주소와 같은지\n"
                       "2) 키를 빠짐없이 정확히 복사했는지 (앞뒤 빈칸 없이)\n"
                       f"(자세히: {str(exc)[:120]})")
    except RateLimitedError:
        return False, "쿠팡이 잠시 쉬라고 했어요. 1분 뒤에 다시 눌러 주세요."
    except TransientError:
        return False, "인터넷 연결을 확인하고 다시 눌러 주세요."
    except PermanentError as exc:
        return False, f"쿠팡이 요청을 이해하지 못했어요. 개발자에게 알려 주세요.\n(자세히: {str(exc)[:160]})"
    except CoupangError as exc:
        return False, str(exc)


def test_supabase(sync: SupabaseSync) -> tuple[bool, str]:
    try:
        for table in ("orders", "sales", "product_costs", "expenses", "sync_runs"):
            sync.call("GET", table, {"select": "*", "limit": 1}, None, {})
        return True, "장부 서버와 연결됐어요."
    except SupabaseError as exc:
        return False, f"장부 서버에 연결하지 못했어요. ({str(exc)[:160]})"


# ---------- 연습 데이터 지우기 ----------

MOCK_ITEM_IDS = [p.vendor_item_id for p in PRODUCTS]


def purge_mock(store: Store, sync: SupabaseSync | None = None) -> dict:
    """연습(mock) 데이터를 이 PC와 장부 서버에서 지운다. 실제 데이터는 건드리지 않는다."""
    counts = {}
    with store.conn:
        for table in ("orders", "claims", "sales", "payouts", "option_fee_rates", "rg_inventory"):
            counts[table] = store.conn.execute(
                f"DELETE FROM {table} WHERE source IN ('mock', 'mock_rocket_growth')").rowcount
        marks = ",".join("?" for _ in MOCK_ITEM_IDS)
        store.conn.execute(f"DELETE FROM products WHERE vendor_item_id IN ({marks})", MOCK_ITEM_IDS)
        store.conn.execute(f"DELETE FROM product_costs WHERE vendor_item_id IN ({marks})", MOCK_ITEM_IDS)
        counts["fx_daily"] = store.conn.execute("DELETE FROM fx_daily WHERE provider='mock'").rowcount
        store.conn.execute("DELETE FROM expenses")
        store.conn.execute("DELETE FROM sync_runs WHERE mode='mock'")
        store.conn.execute("DELETE FROM app_state WHERE key IN ('supabase_pushed','last_supabase_error')")
    if sync is not None:
        ids = "(" + ",".join(MOCK_ITEM_IDS) + ")"
        for table in ("orders", "claims", "sales", "payouts"):
            sync.call("DELETE", table, {"source": "in.(mock,mock_rocket_growth)"}, None, {"Prefer": "return=minimal"})
        sync.call("DELETE", "products", {"vendor_item_id": f"in.{ids}"}, None, {"Prefer": "return=minimal"})
        sync.call("DELETE", "product_costs", {"vendor_item_id": f"in.{ids}"}, None, {"Prefer": "return=minimal"})
        sync.call("DELETE", "expenses", {"id": "gte.0"}, None, {"Prefer": "return=minimal"})
        sync.call("DELETE", "sync_runs", {"mode": "eq.mock"}, None, {"Prefer": "return=minimal"})
        try:
            sync.call("DELETE", "option_fee_rates", {"source": "eq.mock"}, None, {"Prefer": "return=minimal"})
        except SupabaseError as exc:   # selling_costs.sql 실행 전의 장부 서버
            if "PGRST205" not in str(exc) and "42P01" not in str(exc):
                raise
        try:
            sync.call("DELETE", "fx_daily", {"provider": "eq.mock"}, None, {"Prefer": "return=minimal"})
        except SupabaseError as exc:   # cost_basis.sql 실행 전의 장부 서버
            if "PGRST205" not in str(exc) and "42P01" not in str(exc):
                raise
        try:
            sync.call("DELETE", "rg_inventory", {"source": "eq.mock"}, None, {"Prefer": "return=minimal"})
        except SupabaseError as exc:   # 로켓그로스 재고 표가 없는 장부 서버
            if "PGRST205" not in str(exc) and "42P01" not in str(exc):
                raise
    return counts


# ---------- PC 켤 때 자동 실행 ----------

def autostart_enabled() -> bool:
    if sys.platform != "win32":
        return False
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            winreg.QueryValueEx(key, RUN_VALUE)
            return True
    except OSError:
        return False


def set_autostart(enabled: bool, command: list[str]) -> None:
    """현재 사용자의 시작프로그램에 등록한다(관리자 권한 필요 없음). 작업 관리자 → 시작 앱에서도 보인다."""
    if sys.platform != "win32":
        return
    import subprocess
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
        if enabled:
            winreg.SetValueEx(key, RUN_VALUE, 0, winreg.REG_SZ, subprocess.list2cmdline(command))
        else:
            try:
                winreg.DeleteValue(key, RUN_VALUE)
            except FileNotFoundError:
                pass


def create_desktop_shortcut(command: list[str], working_dir: Path, name: str = "쿠팡 장부 수집기") -> bool:
    """바탕화면 바로가기를 만든다. 실패해도 프로그램 사용에는 지장이 없다."""
    if sys.platform != "win32":
        return False
    import subprocess
    target, args = command[0], subprocess.list2cmdline(command[1:])
    script = (
        "$d=[Environment]::GetFolderPath('Desktop');"
        f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d '{name}.lnk'));"
        f"$s.TargetPath='{target}';$s.Arguments='{args}';$s.WorkingDirectory='{working_dir}';$s.Save()"
    )
    try:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                       check=True, timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return True
    except Exception:
        return False


# ---------- 문제 해결 정보 ----------

SECRET_HINTS = ("KEY", "SECRET", "TOKEN", "WEBHOOK", "PASSWORD")


def support_report(store: Store, config: Config, log_file: Path, lines: int = 40) -> str:
    """개발자에게 보낼 정보. 키·비밀값은 넣지 않는다."""
    runs = [
        {"시작": r["started_at"][:16], "결과": r["status"], "오류": (r["error"] or "")[:200]}
        for r in store.recent_runs(5)
    ]
    settings = {
        "모드": config.mode,
        "쿠팡 키 입력됨": config.has_coupang_keys,
        "업체코드": config.vendor_id[:3] + "…" if config.vendor_id else "",
        "등록한 IP": config.registered_ip,
        "키 발급일": config.key_issued_at.isoformat() if config.key_issued_at else "",
        "장부 서버 연결 설정": config.supabase_configured,
        "수집 간격(분)": config.collect_every_minutes,
    }
    tail = []
    if log_file.exists():
        tail = log_file.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:]
        tail = [line for line in tail if not any(h in line.upper() for h in ("SB_SECRET", "SECRET_KEY="))]
    problems = store.get_state("section_problems") or ""
    diagnostics = []
    diag_dir = Path(config.db_path).resolve().parent / "diagnostics"
    if diag_dir.is_dir():
        for path in sorted(diag_dir.glob("*.json")):
            text = path.read_text(encoding="utf-8", errors="replace")
            diagnostics += [f"--- 진단 {path.name} ---", text[:2500] + (" …(잘림)" if len(text) > 2500 else "")]
    return "\n".join([
        "[쿠팡 장부 문제 해결 정보]",
        *([f"못 가져온 부분: {problems}"] if problems else []),
        f"버전 {__version__} ({BUILD}) · {platform.system()} {platform.release()} · Python {platform.python_version()}",
        "설정: " + json.dumps(settings, ensure_ascii=False),
        "최근 수집: " + json.dumps(runs, ensure_ascii=False),
        "--- 최근 기록 ---",
        *tail,
        *diagnostics,
    ])


# pytest 가 이름만 보고 시험 함수로 착각하지 않게
test_coupang.__test__ = False
test_supabase.__test__ = False
