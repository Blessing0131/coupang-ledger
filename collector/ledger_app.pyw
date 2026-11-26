"""쿠팡 장부 수집기 실행 파일. 더블클릭하면 창 없이 켜지고 트레이에 아이콘이 생긴다.
PyInstaller 로 .exe 를 만들 때도 이 파일을 시작점으로 쓴다."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ledger.app import main  # noqa: E402

raise SystemExit(main())
