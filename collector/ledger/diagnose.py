"""첫 실제 연결용 진단.

각 API를 하루치만 불러 응답 구조를 파일로 저장한다. 구매자 정보로 보이는 값은 모두 지운다.
판매자가 자기 PC에서 실행하고, 개발자는 이 파일만 받아 필드 이름을 맞춘다. 키는 개발자에게 가지 않는다.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path

from . import fetch

PII_HINTS = ("name", "phone", "addr", "address", "postcode", "zip", "email", "safenumber",
             "receiver", "orderer", "requester", "personal", "customs")
KEEP_EXACT = {"vendorItemName", "productName", "sellerProductName"}


def redact(value, parent_key: str = ""):
    if isinstance(value, dict):
        out = {}
        for key, inner in value.items():
            lowered = key.lower()
            if key not in KEEP_EXACT and any(hint in lowered for hint in PII_HINTS):
                out[key] = "<삭제됨>"
            else:
                out[key] = redact(inner, key)
        return out
    if isinstance(value, list):
        return [redact(item, parent_key) for item in value[:3]]   # 구조만 보면 되므로 3개까지
    return value


def run_diagnose(client, today: date, out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    day = today - timedelta(days=1)
    samples = {
        "ordersheets": lambda: [s for s in fetch.iter_ordersheets(client, day - timedelta(days=6), day)][:3],
        "return_requests": lambda: [r for r in fetch.iter_return_requests(client, day - timedelta(days=13), day)][:3],
        "revenue_history": lambda: [r for r in fetch.iter_revenue_history(client, day - timedelta(days=13), day)][:3],
        "settlement_histories": lambda: client.list_settlement_histories(f"{day:%Y-%m}"),
    }
    written = []
    for name, loader in samples.items():
        path = out_dir / f"{name}.json"
        try:
            payload = {"ok": True, "sample": redact(loader())}
        except Exception as exc:
            payload = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        written.append(path)
    return written
