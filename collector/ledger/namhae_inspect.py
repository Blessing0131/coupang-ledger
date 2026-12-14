"""남해운송 응답 점검(개발자용): `python -m ledger namhae-inspect --file 응답.json` 또는 `--order 주문번호`.

응답에 어떤 칸이 있는지, 칸마다 형식과 예시 값, `namhae_fields.py` 의 어느 후보와 맞는지 보여 주고
docs/reference/namhae-api.md 의 '실제 응답에서 확인한 필드' 부분을 새로 쓴다.

개인정보 막기:
- 받는 사람 이름·주소·전화·메일·통관부호·송장번호·대화처럼 보이는 칸(namhae_fields.is_private_key)은 값을 **절대** 보여 주지 않는다.
- 모르는 칸의 글자 값도 그대로 보여 주지 않고 모양만(글자 수, 숫자·한글 여부, 전화번호·메일처럼 보이는지) 보여 준다.
- 문서(공개 저장소)에는 상품명·주문번호 같은 글자 값도 모양만 적는다. 숫자·상태·날짜만 그대로 적는다.
응답 원문은 파일로 저장하지 않는다.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from .namhae_client import NamhaeError, _parse_order
from .namhae_fields import CANDIDATES, KNOWN_KEYS, READERS, Field, is_private_key

DOC_START = "<!-- namhae-inspect:start (python -m ledger namhae-inspect 가 이 사이를 새로 씀) -->"
DOC_END = "<!-- namhae-inspect:end -->"
DEFAULT_DOC = Path(__file__).resolve().parents[2] / "docs" / "reference" / "namhae-api.md"

HIDDEN = "값 숨김(개인정보)"
# 문서에도 값을 그대로 적어도 되는 칸(상태·코드·금액). 나머지 알려진 글자 칸은 문서에서 모양만.
DOC_RAW_KEYS = {"result_code", "state_nm", "pro_state_nm", "payment_yn", "payment_mny", "pro_no"}
PHONE = re.compile(r"(?:\+?\d{1,3}[- ]?)?\d{2,4}[- ]\d{3,4}[- ]\d{4}|01[016789]\d{7,8}")
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", re.I)


@dataclass
class KeyRow:
    path: str
    kind: str
    sample: str          # 터미널용(알려진 칸은 값, 모르는 칸은 모양)
    doc_sample: str      # 문서용(숫자·상태·날짜만 값)
    present: int = 1     # 상품 목록이면 몇 줄에 있었는지
    total: int = 1
    match: str = ""
    private: bool = False


@dataclass
class FieldResult:
    field: Field
    matched_key: str | None
    readable: int
    unread: int
    total: int


@dataclass
class Report:
    rows: list[KeyRow]
    fields: list[FieldResult]
    parse_message: str
    items: int
    warnings: list[str] = field(default_factory=list)


def _type_name(value: object) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "참/거짓"
    if isinstance(value, int):
        return "정수"
    if isinstance(value, float):
        return "소수"
    if isinstance(value, str):
        return "글자"
    if isinstance(value, list):
        return "목록"
    if isinstance(value, dict):
        return "묶음"
    return type(value).__name__


def shape(value: object) -> str:
    """값을 드러내지 않고 모양만 설명한다."""
    if isinstance(value, bool) or value is None:
        return repr(value)
    if isinstance(value, (int, float)):
        digits = len(re.sub(r"\D", "", str(value)))
        return f"숫자 {digits}자리"
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return "빈 글자"
        if EMAIL.search(text):
            return f"글자 {len(text)}자 · 메일 주소처럼 보임(개인정보일 수 있음)"
        if PHONE.search(text):
            return f"글자 {len(text)}자 · 전화번호처럼 보임(개인정보일 수 있음)"
        if READERS["datetime"](text):
            return "날짜 모양" + (" (시각 포함)" if len(text) > 10 else "")
        if re.fullmatch(r"https?://\S+", text):
            return "인터넷 주소 모양"
        kinds = [name for name, pattern in (("숫자", r"\d"), ("한글", r"[가-힣]"), ("영문", r"[A-Za-z]"),
                                             ("한자", r"[一-鿿]")) if re.search(pattern, text)]
        return f"글자 {len(text)}자" + (f" ({'·'.join(kinds)})" if kinds else "")
    if isinstance(value, list):
        return f"목록 {len(value)}개"
    if isinstance(value, dict):
        return f"묶음 칸 {len(value)}개"
    return "알 수 없음"


def _clip(text: str, limit: int = 60) -> str:
    return text if len(text) <= limit else text[:limit] + "…"


def _known(key: str) -> bool:
    return key in KNOWN_KEYS or any(key in f.candidates for f in CANDIDATES)


def describe(key: str, value: object, *, for_doc: bool) -> str:
    if is_private_key(key):
        return HIDDEN
    if isinstance(value, (list, dict)):
        return shape(value)
    small_number = isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) < 1_000_000
    if not _known(key):
        # 모르는 칸: 작은 숫자와 Y/N 같은 짧은 부호만 그대로, 나머지는 모양만.
        if small_number or (isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9]{1,2}", value.strip())):
            return repr(value)
        return shape(value)
    if for_doc and not (key in DOC_RAW_KEYS or small_number or (isinstance(value, str) and READERS["datetime"](value))):
        # 문서는 공개 저장소에 올라간다: 상품명·주문번호·상품 주소는 모양만.
        if isinstance(value, str) and READERS["decimal"](value) is not None and len(value) <= 12:
            return repr(value)
        return shape(value)
    return _clip(repr(value))


def _match_text(key: str) -> str:
    hits = []
    for f in CANDIDATES:
        if key in f.candidates:
            rank = f.candidates.index(key) + 1
            hits.append(f"{f.label}({f.column}{'·주문' if f.level == 'order' else ''}) 후보 {rank}번")
    if key in KNOWN_KEYS:
        hits.append("지금 읽는 칸")
    return ", ".join(hits)


def _rows_for(prefix: str, entries: list[dict]) -> list[KeyRow]:
    keys: list[str] = []
    for entry in entries:
        for key in entry:
            if key not in keys:
                keys.append(key)
    rows = []
    for key in keys:
        present = [e[key] for e in entries if key in e]
        sample_value = next((v for v in present if v not in (None, "")), present[0])
        kinds = sorted({_type_name(v) for v in present})
        private = is_private_key(key)
        rows.append(KeyRow(
            path=f"{prefix}{key}", kind="/".join(kinds),
            sample=describe(key, sample_value, for_doc=False), doc_sample=describe(key, sample_value, for_doc=True),
            present=len(present), total=len(entries), match=_match_text(key), private=private,
        ))
        # 개인정보 칸 안쪽(예: chat_inf)은 들여다보지 않는다.
        if private:
            continue
        nested = [v for v in present if isinstance(v, dict)] + [x for v in present if isinstance(v, list)
                                                                   for x in v if isinstance(x, dict)]
        if nested:
            rows.extend(_rows_for(f"{prefix}{key}[].", nested))
    return rows


def _field_results(data: dict) -> list[FieldResult]:
    items = [e for e in data.get("pro_inf") or [] if isinstance(e, dict)] if isinstance(data.get("pro_inf"), list) else []
    results = []
    for f in CANDIDATES:
        entries = items if f.level == "item" else [data]
        matched = None
        readable = unread = 0
        for entry in entries:
            for key in f.candidates:
                value = entry.get(key)
                if value is None or value == "":
                    continue
                matched = matched or key
                if READERS[f.kind](value) is None:
                    unread += 1
                else:
                    readable += 1
                break
        results.append(FieldResult(f, matched, readable, unread, len(entries)))
    return results


def inspect_response(data: object) -> Report:
    if not isinstance(data, dict):
        return Report([], [], "응답이 JSON 묶음({ ... })이 아니에요.", 0)
    rows = _rows_for("", [data])
    order_no = data.get("order_no")
    try:
        order = _parse_order(data, order_no if isinstance(order_no, str) else "")
        parse_message = f"지금 코드로 읽기: 성공 · 상품 {len(order.items)}줄"
        if order.unread_fields:
            parse_message += f" · 형식을 읽지 못한 후보 칸: {', '.join(order.unread_fields)}"
    except NamhaeError as exc:
        parse_message = f"지금 코드로 읽기: 실패 · {exc}"
    items = len(data["pro_inf"]) if isinstance(data.get("pro_inf"), list) else 0
    report = Report(rows, _field_results(data), parse_message, items)
    looks_private = [r.path for r in rows if not r.private and "개인정보일 수 있음" in r.sample]
    if looks_private:
        report.warnings.append("개인정보처럼 보이는 값이 있는데 막는 목록에 없는 칸: " + ", ".join(looks_private)
                               + " → namhae_fields.py PRIVATE_KEYS 에 더하세요.")
    return report


def render_text(report: Report) -> str:
    lines = [report.parse_message, ""]
    lines.append("[응답에 있는 칸] (개인정보 칸은 값을 가리고, 모르는 칸은 모양만 보여 줘요)")
    for row in report.rows:
        count = f" {row.present}/{row.total}줄" if row.total > 1 else ""
        match = f"  ← {row.match}" if row.match else ("  ← 모르는 칸" if not row.private else "")
        lines.append(f"  {row.path:<32} {row.kind:<8}{count} {row.sample}{match}")
    lines += ["", "[장부 칸과 맞춘 결과] (namhae_fields.py)"]
    for result in report.fields:
        f = result.field
        state = "확인됨" if f.confirmed else "추정"
        if result.matched_key:
            found = f"{result.matched_key} · 읽음 {result.readable}/{result.total}" + (
                f" · 형식 못 읽음 {result.unread}" if result.unread else "")
        else:
            found = "없음(후보 중 어느 칸도 응답에 없음)"
        lines.append(f"  {f.label:<14} {f.column:<18} [{state}] {found}")
    lines += [f"! {w}" for w in report.warnings]
    return "\n".join(lines)


def render_markdown(report: Report, source: str, day: str) -> str:
    out = [f"점검한 날: {day} · 자료: {source} · {report.parse_message}", ""]
    out += ["| 칸 | 형식 | 예시(공개 문서라 숫자·상태·날짜만 값) | 장부 칸 후보 |", "| --- | --- | --- | --- |"]
    for row in report.rows:
        count = f" ({row.present}/{row.total}줄)" if row.total > 1 else ""
        out.append(f"| `{row.path}` | {row.kind}{count} | {row.doc_sample} | {row.match or ('개인정보 · 저장 안 함' if row.private else '모르는 칸 · 저장 안 함')} |")
    out += ["", "| 장부 칸 | 이름 | 확인 | 맞은 칸 | 읽은 줄 |", "| --- | --- | --- | --- | --- |"]
    for result in report.fields:
        f = result.field
        out.append(f"| `{f.column}`{' (주문)' if f.level == 'order' else ''} | {f.label} | {'확인됨' if f.confirmed else '추정 (CONFIRMED=False)'} "
                   f"| {('`' + result.matched_key + '`') if result.matched_key else '없음'} | {result.readable}/{result.total}"
                   f"{f' · 못 읽음 {result.unread}' if result.unread else ''} |")
    out += [f"\n> 주의: {w}" for w in report.warnings]
    return "\n".join(out)


def update_doc(path: Path, section: str) -> bool:
    """문서의 표시 사이를 새로 쓴다. 문서나 표시가 없으면 False."""
    if not path.exists():
        return False
    text = path.read_text(encoding="utf-8")
    if DOC_START not in text or DOC_END not in text:
        return False
    head, rest = text.split(DOC_START, 1)
    _, tail = rest.split(DOC_END, 1)
    path.write_text(f"{head}{DOC_START}\n{section}\n{DOC_END}{tail}", encoding="utf-8")
    return True


def run_inspect(data: object, source: str, doc: Path | None, today: str | None = None) -> tuple[Report, str]:
    report = inspect_response(data)
    text = render_text(report)
    if doc is not None:
        day = today or datetime.now().strftime("%Y-%m-%d")
        if update_doc(doc, render_markdown(report, source, day)):
            text += f"\n\n문서를 새로 썼어요: {doc}"
        else:
            text += f"\n\n문서를 찾지 못해 쓰지 않았어요: {doc}"
    return report, text
