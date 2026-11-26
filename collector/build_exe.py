"""실행 파일 'CoupangLedger.exe' 한 개를 만든다. (Windows 에서 실행)

보통은 GitHub Actions(.github/workflows/build-exe.yml)가 자동으로 만들어 Releases 에 올린다.
직접 만들 때만 아래처럼 한다.

    cd collector
    python -m pip install -r requirements-app.txt pyinstaller
    python build_exe.py

결과: collector/dist/CoupangLedger.exe
"""

import subprocess
import sys
from pathlib import Path

# GitHub Actions 의 Windows 콘솔은 한글을 못 찍어서(cp1252) 마지막 안내에서 멈췄다. UTF-8 로 바꾼다.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from ledger.icons import write_ico  # noqa: E402

if sys.platform != "win32":
    sys.exit("Windows 에서 실행해 주세요. (exe 는 Windows 에서만 만들 수 있어요)")

build = HERE / "build"
build.mkdir(exist_ok=True)
ico = build / "app.ico"
write_ico(ico)

subprocess.run([
    sys.executable, "-m", "PyInstaller",
    "--noconfirm", "--clean", "--onefile", "--windowed",
    "--name", "CoupangLedger",   # GitHub 내려받기에서 한글 파일 이름이 깨지지 않게 영문
    "--icon", str(ico),
    "--add-data", f"{HERE / 'ledger' / 'schema_sqlite.sql'};ledger",
    "--hidden-import", "pystray._win32",
    "--distpath", str(HERE / "dist"),
    "--workpath", str(build / "pyinstaller"),
    "--specpath", str(build),
    str(HERE / "ledger_app.pyw"),
], check=True, cwd=HERE)
print(f"\n완성: {HERE / 'dist' / 'CoupangLedger.exe'}")
