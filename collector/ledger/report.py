"""장부 요약: 주문금액, 정산액, 예상이익, 다음 지급. 휴대폰 첫 화면에 들어갈 숫자와 같다.

네 숫자는 기준 날짜가 다르다.
- 주문금액: 주문일 기준, 취소·반품 완료분을 뺀다.
- 정산액: 매출인식일(구매확정 등) 기준.
- 예상이익: 정산액 − 매입원가 − 직접 입력한 비용. 원가가 없는 상품은 빼고 따로 표시한다.
- 지급: 지급(예정)일 기준.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date, timedelta

from .store import COMPLETED_CLAIMS, Store
from .timeutil import to_kst_iso


@dataclass
class Summary:
    month: str
    order_gross: int = 0
    order_claimed: int = 0
    order_count: int = 0
    claim_count: int = 0
    settlement: int = 0
    profit: int = 0
    expenses: int = 0
    missing_cost: dict[str, str] = field(default_factory=dict)
    next_payout: dict | None = None
    last_payout: dict | None = None
    last_sync: str | None = None

    @property
    def order_net(self) -> int:
        return self.order_gross - self.order_claimed

    @property
    def profit_after_expenses(self) -> int:
        return self.profit - self.expenses


def daily_order_previews(store: Store, first_day: str, mode: str = "live") -> dict:
    days: dict = {}
    lower_bound = (date.fromisoformat(first_day) - timedelta(days=1)).isoformat()
    for row in store.conn.execute(
        "SELECT ordered_at, source, vendor_item_id, product_name, quantity, order_amount FROM orders "
        "WHERE ordered_at >= ? AND source IN ('api', 'mock', 'rocket_growth_api', 'mock_rocket_growth')", (lower_bound,),
    ):
        if row["source"].startswith("mock") != (mode == "mock"):
            continue
        day = to_kst_iso(row["ordered_at"])[:10]
        if day < first_day:
            continue
        channel = "growth" if row["source"].endswith("rocket_growth") or row["source"] == "rocket_growth_api" else "seller"
        option_id = row["vendor_item_id"]
        items = days.setdefault(day, {}).setdefault(channel, {})
        item = items.setdefault(option_id, {"vendorItemId": option_id, "name": "", "channel": channel, "amount": 0, "quantity": 0})
        item["name"] = max(item["name"], row["product_name"] or "")
        item["quantity"] += row["quantity"]
        item["amount"] += row["order_amount"]
    return {day: {channel: list(items.values()) for channel, items in channels.items()} for day, channels in days.items()}


def claim_deductions(store: Store):
    """원 배송번호가 있는 수량부터 배분하고, 나머지는 잔여 배송분 평균 단가를 쓴다."""
    for _, day, _, amount, receipts in claim_parts(store):
        yield day, amount, receipts


def pc_order_days(store: Store, today: date, mode: str = "live", days: int = 32) -> list[dict]:
    """PC 장부가 WING 자료 없는 날에 '잠정'으로만 보여 주는 주문 합계. 완료된 취소·반품은 뺀다.

    seller·growth 는 그날이 끝난 뒤 그 판매방식을 끝까지 조회했는지다. 로켓그로스는 쿠팡이
    취소를 알려 주지 않아 실제보다 많을 수 있다.
    """
    first = today - timedelta(days=days - 1)
    found = daily_order_previews(store, first.isoformat(), mode)
    source = "mock" if mode == "mock" else "api"
    for (order_id, option_id, origin), day, quantity, amount, _ in claim_parts(store):
        item = next((i for i in found.get(day, {}).get("seller", []) if i["vendorItemId"] == option_id), None)
        if origin == source and item:
            item["quantity"] -= quantity
            item["amount"] -= amount
    sections = json.loads(store.get_state(f"coverage:{mode}") or "{}")

    def settled(name: str, day: str) -> bool:
        return any(start <= day <= end for start, end in sections.get(name, {}).get("settled", []))

    result = []
    for offset in range(days):
        day = (first + timedelta(days=offset)).isoformat()
        items = [i for channel in ("seller", "growth") for i in found.get(day, {}).get(channel, [])
                 if i["quantity"] or i["amount"]]
        seller, growth = settled("orders", day), settled("rocket_growth_orders", day)
        if items or seller or growth:
            result.append({"date": day, "seller": seller, "growth": growth, "items": items})
    return result


def claim_parts(store: Store):
    """완료된 취소·반품을 (주문·옵션·출처, 주문일, 수량, 금액, 접수번호)로 나눈다."""
    claims = {}
    for c in store.conn.execute("SELECT * FROM claims"):
        if c["claim_status"] not in COMPLETED_CLAIMS:
            continue
        key = (c["order_id"], c["vendor_item_id"], c["source"])
        boxes, receipts = claims.setdefault(key, ({}, set()))
        receipts.add(c["receipt_id"])
        parts = json.loads(c["shipment_quantities"]) if c["shipment_quantities"] else {"": c["quantity"]}
        for box, count in parts.items():
            boxes[box] = boxes.get(box, 0) + max(0, count)
    daily = {}
    taken = {}
    for row in store.conn.execute("SELECT * FROM orders WHERE quantity>0 ORDER BY ordered_at"):
        key = (row["order_id"], row["vendor_item_id"], row["source"])
        if key not in claims:
            continue
        boxes, _ = claims[key]
        day = row["ordered_at"][:10]
        qty, amount = row["quantity"], row["order_amount"]
        take = min(qty, boxes.pop(row["shipment_box_id"], 0))
        deduction = (2 * amount * take + qty) // (2 * qty)
        taken[key, day] = taken.get((key, day), 0) + take
        remaining, value, exact = daily.get((key, day), (0, 0, 0))
        daily[key, day] = remaining + qty - take, value + amount - deduction, exact + deduction
    for (key, day), (qty, amount, exact) in daily.items():
        boxes, receipts = claims[key]
        take = min(boxes.get("", 0), qty)
        boxes[""] = boxes.get("", 0) - take
        if exact or take:
            deduction = exact + ((2 * amount * take + qty) // (2 * qty) if qty else 0)
            yield key, day, taken[key, day] + take, deduction, receipts


def build_summary(store: Store, month: str, today: date) -> Summary:
    s = Summary(month=month)
    conn = store.conn
    like = f"{month}%"

    row = conn.execute(
        "SELECT COALESCE(SUM(order_amount),0) AS amt, COUNT(DISTINCT order_id) AS n "
        "FROM orders WHERE ordered_at LIKE ?", (like,)).fetchone()
    s.order_gross, s.order_count = int(row["amt"]), int(row["n"])

    receipts = set()
    for day, amount, receipt_ids in claim_deductions(store):
        if day.startswith(month):
            s.order_claimed += amount
            receipts.update(receipt_ids)
    s.claim_count = len(receipts)

    for sale in conn.execute("SELECT * FROM sales WHERE recognition_date LIKE ?", (like,)):
        s.settlement += int(sale["settlement_amount"])
        if sale["vendor_item_id"] == "DELIVERY":
            s.profit += int(sale["settlement_amount"])
            continue
        cost = store.sale_cost(sale)
        if cost is None:
            s.missing_cost[sale["vendor_item_id"]] = sale["product_name"]
            continue
        s.profit += int(sale["settlement_amount"]) - cost[0]

    row = conn.execute("SELECT COALESCE(SUM(amount),0) AS amt FROM expenses WHERE expense_date LIKE ?",
                       (like,)).fetchone()
    s.expenses = int(row["amt"])

    nxt = conn.execute(
        "SELECT settlement_date, SUM(final_amount) AS amt FROM payouts "
        "WHERE status <> 'DONE' AND settlement_date >= ? GROUP BY settlement_date "
        "ORDER BY settlement_date LIMIT 1", (today.isoformat(),)).fetchone()
    if nxt:
        s.next_payout = {"date": nxt["settlement_date"], "amount": int(nxt["amt"])}
    last = conn.execute(
        "SELECT settlement_date, SUM(final_amount) AS amt FROM payouts WHERE status = 'DONE' "
        "GROUP BY settlement_date ORDER BY settlement_date DESC LIMIT 1").fetchone()
    if last:
        s.last_payout = {"date": last["settlement_date"], "amount": int(last["amt"])}

    success = store.last_success()
    s.last_sync = success["finished_at"] if success else None
    return s


def won(value: int) -> str:
    return f"{value:,}원"


def format_summary(s: Summary) -> str:
    lines = [
        f"■ {s.month} 장부 요약",
        f"  마지막 수집: {s.last_sync or '아직 없음'}",
        "",
        f"  주문금액     {won(s.order_net):>14}  (주문 {s.order_count}건, 취소·반품 {s.claim_count}건 {won(s.order_claimed)} 제외)",
        f"  정산액       {won(s.settlement):>14}  (매출인식일 기준)",
        f"  예상이익     {won(s.profit_after_expenses):>14}  (원가 입력 상품만, 비용 {won(s.expenses)} 반영)",
    ]
    if s.next_payout:
        lines.append(f"  다음 지급    {won(s.next_payout['amount']):>14}  ({s.next_payout['date']} 예정)")
    if s.last_payout:
        lines.append(f"  최근 지급    {won(s.last_payout['amount']):>14}  ({s.last_payout['date']} 완료)")
    if s.missing_cost:
        lines.append("")
        lines.append(f"  ! 원가 미입력 상품 {len(s.missing_cost)}개 - 이익 합계에서 빠졌습니다")
        for vid, name in sorted(s.missing_cost.items()):
            lines.append(f"    - {vid} {name}")
    return "\n".join(lines)
