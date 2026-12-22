"""첫 실제 연결용 진단.

각 API를 하루치만 불러 응답 구조를 파일로 저장한다. 칸 이름은 모두 남기되 값은 장부 계산에 쓰는
수량·금액·상태·날짜·상품번호만 남긴다. 그 밖의 값은 글자 수와 종류만 적는다(구매자가 적은 글이 섞일 수 있어서).
판매자가 자기 PC에서 실행하고, 개발자는 이 파일만 받아 필드 이름을 맞춘다. 키는 개발자에게 가지 않는다.
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from pathlib import Path

from . import fetch

# 안쪽까지 통째로 지우는 칸(사람·배송지 묶음)
PII_HINTS = ("name", "phone", "addr", "address", "postcode", "zip", "email", "safenumber",
             "receiver", "orderer", "requester", "personal", "customs", "invoice", "message", "memo")
# 값을 남기는 칸. 이름이 목록에 있고, 값의 모양까지 맞아야 남는다.
KEEP_NUMBER = re.compile(r"(count|quantity|qty|price|amount|fee|ratio|rate|vat|discount|coupon|total|sale|cost)$")
KEEP_CODE = {"status", "receiptstatus", "receipttype", "saletype", "settlementtype", "currencycode", "currency",
             "canceltype", "faultbytype", "releasestatus", "code", "taxtype", "deliverychargetypename"}
KEEP_TEXT = {"vendorItemName", "productName", "sellerProductName"}   # 판매자가 지은 상품 이름
KEEP_ID = {"vendoritemid", "productid", "sellerproductid", "itemid", "sellerproductitemid"}
CODE = re.compile(r"[A-Z][A-Z0-9_]{0,39}|\d{1,3}")
NUMBER = re.compile(r"-?\d{1,13}(\.\d{1,6})?")
DATE = re.compile(r"\d{4}-\d{2}(-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?)?")


MASKED = re.compile(r"<(글자|숫자) \d+자>|<삭제됨>")


def _shape(value) -> str:
    if isinstance(value, str) and MASKED.fullmatch(value):   # 이미 거른 파일을 다시 거를 때
        return value
    kind = "글자" if isinstance(value, str) else "숫자"
    return f"<{kind} {len(str(value))}자>"


def _keep(key: str, value) -> bool:
    lowered, text = key.lower(), str(value)
    if lowered in KEEP_ID:
        return text.isascii() and text.isdigit()
    if lowered in KEEP_CODE:
        return bool(CODE.fullmatch(text))
    if KEEP_NUMBER.search(lowered):
        return bool(NUMBER.fullmatch(text))
    return isinstance(value, str) and bool(DATE.fullmatch(text))


def redact(value, parent_key: str = ""):
    if isinstance(value, dict):
        out = {}
        for key, inner in value.items():
            key = str(key)
            if key in KEEP_TEXT and isinstance(inner, str):
                out[key] = inner[:100]
            elif any(hint in key.lower() for hint in PII_HINTS) and inner is not None:
                out[key] = "<삭제됨>"
            else:
                out[key] = redact(inner, key)
        return out
    if isinstance(value, list):
        return [redact(item, parent_key) for item in value[:3]]   # 구조만 보면 되므로 3개까지
    if value is None or isinstance(value, bool) or value == "":
        return value
    return value if _keep(parent_key, value) else _shape(value)


def error_summary(exc: Exception) -> str:
    """서버가 돌려준 본문이나 응답 값이 섞이지 않게 종류와 상태 번호, 우리가 찾던 칸 이름만 남긴다."""
    text = str(exc)
    status = re.search(r"(?<!\d)[1-5]\d{2}(?!\d)", text[:12])
    if isinstance(exc, KeyError) and exc.args and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,40}", str(exc.args[0])):
        return f"KeyError: {exc.args[0]}"
    return type(exc).__name__ + (f": {status.group()}" if status else "")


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
            payload = {"ok": False, "error": error_summary(exc)}
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        written.append(path)
    return written
