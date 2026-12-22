"""설정 창의 버튼들이 하는 일: 연결 테스트, 연습 데이터 지우기, 자동 실행, 문제 해결 정보."""

from __future__ import annotations

import json
import platform
import re
import sys
from datetime import timedelta
from pathlib import Path

from . import BUILD, __version__
from .config import Config
from .coupang_client import (AuthError, CoupangClient, CoupangError, PermanentError, RateLimitedError,
                             TransientError)
from .diagnose import redact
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


# ---------- 장부 서버 표 점검 (ledger supabase-check) ----------

# README 'SQL 실행 순서'·docs/UPDATE_GUIDE.md·web/demo/db.ts DEMO_SQL_FILES 와 같은 순서(세 곳을 함께 고친다).
# (SQL 파일, 그 파일이 만드는 표·뷰)
SQL_TABLES: list[tuple[str, tuple[str, ...]]] = [
    ("schema.sql", ("orders", "claims", "sales", "payouts", "products", "product_costs", "expenses",
                    "sync_runs", "app_state", "rg_inventory", "namhae_orders", "namhae_order_items")),
    ("daily_reports.sql", ("daily_reports",)),
    ("inventory.sql", ("stock_products", "stock_options", "weekly_exchange_rates", "purchase_orders",
                       "stock_lots", "stock_movements", "stock_balances", "inventory_sale_costs")),
    ("selling_costs.sql", ("option_fee_rates", "option_cost_rules")),
    ("cost_basis.sql", ("fx_daily", "sku_unit_costs")),
    # 새 표 없이 일별 자료 규칙만 넓힌다(최신 daily_reports.sql 에 이미 들어 있음). 순서를 맞추려고 둔다.
    ("daily_reports_ads_products.sql", ()),
    ("rg_settlement.sql", ("rg_settlement_uploads", "rg_settlement_lines")),
    ("recurring_expenses.sql", ("recurring_expenses",)),
    ("namhae_stock.sql", ("namhae_product_links", "namhae_status_rules", "namhae_purchase_lines")),
]


def check_supabase_tables(sync: SupabaseSync) -> tuple[bool, list[str]]:
    """장부 화면이 쓰는 표를 하나씩 읽어 보고 (모두 있는가, 출력할 줄들)을 돌려준다.
    없는 표는 어느 SQL 파일을 실행해야 하는지 알려 준다."""
    lines: list[str] = []
    missing_files: list[str] = []
    other_errors = False
    for sql_file, tables in SQL_TABLES:
        for table in tables:
            try:
                sync.call("GET", table, {"select": "*", "limit": 1}, None, {})
                lines.append(f"  OK   {table}")
            except SupabaseError as exc:
                text = str(exc)
                if "PGRST205" in text or "42P01" in text:
                    lines.append(f"  없음 {table} -> supabase/{sql_file} 실행")
                    if sql_file not in missing_files:
                        missing_files.append(sql_file)
                else:
                    other_errors = True
                    lines.append(f"  실패 {table}: {text[:160]}")
    if missing_files:
        lines.append("Supabase SQL Editor에서 아래 파일을 순서대로 실행하세요(여러 번 실행해도 안전해요):")
        lines.extend(f"  - supabase/{name}" for name in missing_files)
    elif other_errors:
        lines.append("연결이나 권한을 확인하세요(SUPABASE_URL, SUPABASE_SECRET_KEY).")
    else:
        lines.append("Supabase 연결 정상, 필요한 표가 모두 있어요.")
    return not missing_files and not other_errors, lines


# ---------- 연습 데이터 지우기 ----------

MOCK_ITEM_IDS = [p.vendor_item_id for p in PRODUCTS]


def purge_mock(store: Store, sync: SupabaseSync | None = None) -> dict:
    """연습(mock) 데이터를 이 PC와 장부 서버에서 지운다. 실제 데이터는 건드리지 않는다.

    지우는 것은 가짜 쿠팡이 만든 줄(source 'mock'·'mock_rocket_growth', 연습용 상품 ID, 가짜 환율 provider 'mock',
    연습 수집 기록)뿐이다. 비용(expenses)·매달 나가는 돈(recurring_expenses)·직접 입력 환율·판매비용은
    가짜 쿠팡이 만들지 않고 사용자가 장부 화면에서 넣은 것이라 연습 중에 넣은 것과 구별할 수 없으므로 지우지 않는다.
    (연습 중에 넣은 비용은 사용자가 장부 화면의 비용 입력에서 직접 지운다. 설정 창 안내 문구 참고)"""
    counts = {}
    with store.conn:
        for table in ("orders", "claims", "sales", "payouts", "option_fee_rates", "rg_inventory"):
            counts[table] = store.conn.execute(
                f"DELETE FROM {table} WHERE source IN ('mock', 'mock_rocket_growth')").rowcount
        marks = ",".join("?" for _ in MOCK_ITEM_IDS)
        store.conn.execute(f"DELETE FROM products WHERE vendor_item_id IN ({marks})", MOCK_ITEM_IDS)
        store.conn.execute(f"DELETE FROM product_costs WHERE vendor_item_id IN ({marks})", MOCK_ITEM_IDS)
        counts["fx_daily"] = store.conn.execute("DELETE FROM fx_daily WHERE provider='mock'").rowcount
        store.conn.execute("DELETE FROM sync_runs WHERE mode='mock'")
        store.conn.execute("DELETE FROM app_state WHERE key IN ('supabase_pushed','last_supabase_error','last_pull_error','coverage:mock','section_problems')")
    if sync is not None:
        ids = "(" + ",".join(MOCK_ITEM_IDS) + ")"
        for table in ("orders", "claims", "sales", "payouts"):
            sync.call("DELETE", table, {"source": "in.(mock,mock_rocket_growth)"}, None, {"Prefer": "return=minimal"})
        sync.call("DELETE", "products", {"vendor_item_id": f"in.{ids}"}, None, {"Prefer": "return=minimal"})
        sync.call("DELETE", "product_costs", {"vendor_item_id": f"in.{ids}"}, None, {"Prefer": "return=minimal"})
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


PHONE = re.compile(r"(?<!\d)0\d{1,3}[- ]?\d{3,4}[- ]?\d{4}(?!\d)")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")


def mask_support(text: str, config: Config) -> str:
    """마지막 안전장치. 오류 글에 섞여 들어온 업체코드·키·전화번호·이메일을 가린다."""
    for value in (config.access_key, config.secret_key, config.supabase_secret_key, config.vendor_id):
        if value:
            text = text.replace(value, "<가림>")
    return EMAIL.sub("<가림>", PHONE.sub("<가림>", text))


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
            text = _diagnostic_text(path)
            diagnostics += [f"--- 진단 {path.name} ---", text[:2500] + (" …(잘림)" if len(text) > 2500 else "")]
    return mask_support("\n".join([
        "[쿠팡 장부 문제 해결 정보]",
        *([f"못 가져온 부분: {problems}"] if problems else []),
        f"버전 {__version__} ({BUILD}) · {platform.system()} {platform.release()} · Python {platform.python_version()}",
        "설정: " + json.dumps(settings, ensure_ascii=False),
        "최근 수집: " + json.dumps(runs, ensure_ascii=False),
        "--- 최근 기록 ---",
        *tail,
        *diagnostics,
    ]), config)


def _diagnostic_text(path: Path) -> str:
    """예전 버전이 남긴 진단 파일도 지금 기준으로 한 번 더 거른 뒤 붙인다."""
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except ValueError:
        return "(읽을 수 없는 진단 파일)"
    if not isinstance(data, dict):
        return "(읽을 수 없는 진단 파일)"
    clean = {"saved_at": str(data.get("saved_at", ""))[:25], "ok": data.get("ok") is True}
    if "error" in data:
        error = re.match(r"[A-Za-z]+Error(: ([A-Za-z][A-Za-z0-9_]{0,40}|[1-5]\d{2}))?(?=$|[^A-Za-z0-9_])", str(data["error"]))
        clean["error"] = error.group() if error else "(내용 생략)"
    if "sample" in data:
        clean["sample"] = redact(data["sample"])
    return json.dumps(clean, ensure_ascii=False, indent=1)


# pytest 가 이름만 보고 시험 함수로 착각하지 않게
test_coupang.__test__ = False
test_supabase.__test__ = False
