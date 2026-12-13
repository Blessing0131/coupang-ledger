"""남해운송 주문 조회(EX_301) 응답에서 읽을 칸의 이름 후보와 개인정보 칸 막기. **이 파일 한 곳만** 고치면 된다.

남해운송 API 매뉴얼(회원 로그인 뒤에만 보임)을 아직 못 봐서, 수량·위안 단가·옵션·상품 주소·날짜 칸 이름은 **추정**이다.
실제 응답 JSON(개인정보 지운 것)을 받으면:

1. `python -m ledger namhae-inspect --file 응답.json` 으로 어떤 칸이 있는지 본다(개인정보 칸 값은 가려서 보여 줌).
2. 아래 `CANDIDATES` 의 후보 목록 맨 앞에 실제 칸 이름을 넣고(첫 번째로 있는 칸을 쓴다) `confirmed=True` 로 바꾼다.
3. `python -m pytest -q tests` 로 확인한다.

같은 내용의 엑셀(엑셀대량등록·주문 엑셀) 칸 이름 후보는 `web/lib/namhae-format.ts` 에 있다.
docs/reference/namhae-api.md '파일을 받으면 할 일' 참고.
"""

from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Field:
    """장부 칸 하나와 남해운송 응답의 칸 이름 후보(앞에서부터, 처음 있는 칸을 쓴다)."""
    column: str              # 장부 표(namhae_order_items / namhae_orders)의 칸
    label: str               # 화면·점검 출력에 쓰는 이름
    level: str               # "item"(pro_inf 의 상품 한 줄) | "order"(주문 전체)
    kind: str                # "int" | "decimal" | "text" | "url" | "datetime"
    candidates: tuple[str, ...]
    confirmed: bool = False  # 실제 응답·매뉴얼로 확인했으면 True (namhae-inspect 가 문서에 적는다)


# 이미 지금 코드가 읽는 칸(실제 응답 예시로 확인됨). 개인정보가 아니고 값도 보여 줘도 되는 칸.
KNOWN_KEYS = {
    "result_code", "order_no", "state_nm", "payment_inf", "payment_mny", "payment_yn", "pro_inf",
    "pro_no", "pro_code", "pro_nm", "pro_state_nm", "shop_order_no",
}

CANDIDATES: tuple[Field, ...] = (
    Field("quantity", "수량", "item", "int",
          ("pro_cnt", "pro_qty", "pro_ea", "pro_su", "qty", "cnt", "ea", "quantity", "order_cnt", "buy_cnt")),
    Field("unit_price_cny", "위안 단가", "item", "decimal",
          ("pro_price", "pro_unit_price", "pro_danga", "unit_price", "price", "pro_cost", "buy_price")),
    # 합계만 있으면 단가 = 합계 ÷ 수량 으로 만들고 price_from_total 을 켠다(화면에 '합계 ÷ 수량' 표시).
    Field("total_cny", "위안 합계", "item", "decimal",
          ("pro_amt", "pro_tot_amt", "pro_total", "pro_sum", "total_price", "tot_amt", "amt", "amount")),
    Field("option_text", "옵션·규격", "item", "text",
          ("pro_opt", "pro_option", "pro_opt_nm", "opt_nm", "option", "pro_spec", "spec", "pro_color_size")),
    Field("item_url", "상품 주소", "item", "url",
          ("pro_url", "pro_link", "goods_url", "item_url", "url", "link")),
    Field("status_changed_at", "상품 상태가 바뀐 때", "item", "datetime",
          ("pro_state_dt", "pro_upd_dt", "state_dt", "upd_dt", "mod_dt", "chg_dt")),
    Field("ordered_on", "주문일", "order", "datetime",
          ("order_dt", "ord_dt", "reg_dt", "order_date", "wdate", "ins_dt")),
    Field("status_changed_at", "주문 상태가 바뀐 때", "order", "datetime",
          ("state_dt", "upd_dt", "mod_dt", "chg_dt")),
)

ITEM_FIELDS = tuple(f for f in CANDIDATES if f.level == "item")
ORDER_FIELDS = tuple(f for f in CANDIDATES if f.level == "order")
CANDIDATE_KEYS = {key for f in CANDIDATES for key in f.candidates}

# ---------- 개인정보 칸 (저장·출력하지 않는다) ----------

# 이름이 정확히 이것이면 개인정보. trk_no(송장번호)도 저장하지 않는다.
PRIVATE_KEYS = {
    "cons_nm_kr", "cons_nm_en", "cons_addr", "cons_addr2", "cons_zip", "cons_tel", "cons_hp", "cons_email",
    "cons_pccc", "pccc", "trk_no", "chat_inf", "chat_cont", "result_msg",
}
# 이 글자가 들어 있으면 개인정보로 본다(받는 사람·주소·전화·메일·개인통관고유부호·송장·대화 등).
PRIVATE_PATTERN = re.compile(
    r"(cons_|rcv|recv|receiver|recipient|buyer|orderer|sender|addr|zip|post|tel|phone|(^|_)hp($|_)|mobile|"
    r"e?mail|contact|pccc|customs|clearance|cust_?no|jumin|ssn|birth|passport|trk|invoice|tracking|chat|memo|msg|"
    r"(^|_)(mem|user|cust|ord|rcv|cons)_?(nm|name)|nm_(kr|en)$|(^|_)name($|_))",
    re.I,
)


def is_private_key(key: str) -> bool:
    """개인정보(받는 사람 이름·주소·전화·메일·통관부호·송장번호 등)일 수 있는 칸이면 True. 이 칸의 값은 저장·출력하지 않는다."""
    if key in KNOWN_KEYS or key in CANDIDATE_KEYS:
        return False
    return key in PRIVATE_KEYS or bool(PRIVATE_PATTERN.search(key))


# ---------- 값 읽기 (없으면 None, 이상하면 None + 기록) ----------

_DATE = re.compile(r"(\d{4})[-./]?(\d{2})[-./]?(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?")


def _int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        number = value
    elif isinstance(value, float) and value.is_integer():
        number = int(value)
    elif isinstance(value, str) and re.fullmatch(r"\s*(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)\s*", value):
        number = int(value.replace(",", ""))
    else:
        return None
    return number if 1 <= number <= 1_000_000 else None


def _decimal(value: object) -> str | None:
    """0 이상 1천만 미만, 소수 넷째 자리까지. 글자로 돌려준다(부동소수 오차 없이 저장)."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        text = repr(value) if isinstance(value, float) else str(value)
    elif isinstance(value, str):
        text = value.strip().replace(",", "")
    else:
        return None
    if not re.fullmatch(r"[0-9]{1,7}(?:\.[0-9]{1,4})?", text):
        return None
    whole, _, frac = text.partition(".")
    frac = frac.rstrip("0")
    return f"{int(whole)}.{frac}" if frac else str(int(whole))


def _text(value: object, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text[:limit] if text else None


def _url(value: object) -> str | None:
    text = _text(value, 500)
    if text is None or not re.fullmatch(r"https?://[^\s<>\"']+", text):
        return None
    return text


def _datetime(value: object) -> str | None:
    """'2026-12-01', '20261201', '2026.12.01 13:05' 등 → '2026-12-01' 또는 '2026-12-01T13:05:00+09:00'(한국 시각으로 봄)."""
    if not isinstance(value, str):
        return None
    match = _DATE.fullmatch(value.strip())
    if not match:
        return None
    y, m, d, hh, mm, ss = match.groups()
    if not (2000 <= int(y) <= 2100 and 1 <= int(m) <= 12 and 1 <= int(d) <= 31):
        return None
    day = f"{y}-{m}-{d}"
    if hh is None:
        return day
    if int(hh) > 23 or int(mm) > 59 or int(ss or 0) > 59:
        return None
    return f"{day}T{hh}:{mm}:{ss or '00'}+09:00"


READERS = {
    "int": _int,
    "decimal": _decimal,
    "text": lambda v: _text(v, 200),
    "url": _url,
    "datetime": _datetime,
}


def pick(entry: dict, field: Field) -> tuple[object, str | None]:
    """후보 중 entry 에 있는(빈 값이 아닌) 첫 칸의 (원래 값, 칸 이름). 없으면 (None, None)."""
    for key in field.candidates:
        value = entry.get(key)
        if value is not None and value != "":
            return value, key
    return None, None


def read_fields(entry: dict, fields: tuple[Field, ...]) -> tuple[dict, list[str]]:
    """선택 칸을 읽는다. 없으면 None. 있는데 형식이 이상하면 None 으로 두고 칸 이름만 돌려준다(값은 기록하지 않음)."""
    values: dict = {}
    unread: list[str] = []
    for field in fields:
        raw, key = pick(entry, field)
        if key is None:
            values.setdefault(field.column, None)
            continue
        value = READERS[field.kind](raw)
        if value is None:
            unread.append(key)
        if values.get(field.column) is None:
            values[field.column] = value
    return values, unread


def item_extras(entry: dict) -> tuple[dict, list[str]]:
    """pro_inf 상품 한 줄의 선택 칸: quantity, unit_price_cny, price_from_total, option_text, item_url, status_changed_at."""
    values, unread = read_fields(entry, ITEM_FIELDS)
    total = values.pop("total_cny", None)
    values["price_from_total"] = None
    if values.get("unit_price_cny") is not None:
        values["price_from_total"] = False
    elif total is not None and values.get("quantity"):
        unit = round(float(total) / values["quantity"], 4)
        values["unit_price_cny"] = _decimal(f"{unit:.4f}")
        values["price_from_total"] = values["unit_price_cny"] is not None
    return values, unread


def order_extras(data: dict) -> tuple[dict, list[str]]:
    """주문 전체의 선택 칸: ordered_on(날짜만), status_changed_at."""
    values, unread = read_fields(data, ORDER_FIELDS)
    if values.get("ordered_on"):
        values["ordered_on"] = values["ordered_on"][:10]
    return values, unread
