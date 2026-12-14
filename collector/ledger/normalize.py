"""쿠팡 응답을 장부 표의 한 줄로 바꾼다.

장부에 필요한 칸만 골라 담는다. 구매자 이름·주소·전화번호는 여기서 버려지고 어디에도 남지 않는다.
"""

from __future__ import annotations

import json
from datetime import datetime
from decimal import Decimal, InvalidOperation

from .timeutil import KST, to_kst_iso


def _won(value):
    if isinstance(value, dict):
        if value.get("currencyCode") != "KRW" or int(value.get("nanos", 0)):
            raise ValueError("원화 정수 금액이 아닙니다.")
        return int(value["units"])
    return int(value or 0)


def order_rows(sheet: dict, source: str, updated_at: str) -> list[dict]:
    rows = []
    for item in sheet.get("orderItems", []):
        vendor_item_id = str(item["vendorItemId"])
        quantity = int(item.get("shippingCount", 0))
        amount = item.get("orderPrice")
        if amount is None:
            amount = _won(item.get("salesPrice")) * quantity
        rows.append({
            "order_item_key": f"{sheet['shipmentBoxId']}:{vendor_item_id}",
            "order_id": str(sheet["orderId"]),
            "shipment_box_id": str(sheet["shipmentBoxId"]),
            "vendor_item_id": vendor_item_id,
            "product_name": item.get("vendorItemName", ""),
            "ordered_at": to_kst_iso(sheet["orderedAt"]),
            "status": sheet.get("status", ""),
            "quantity": quantity,
            "order_amount": _won(amount) - _won(item.get("discountPrice")),
            "source": source,
            "updated_at": updated_at,
        })
    return rows


def claim_rows(receipt: dict, source: str, updated_at: str) -> list[dict]:
    # 한 접수의 같은 옵션이 여러 배송 묶음에 있어도 기존 접수·옵션 키를 보존한다.
    groups = {}
    for item in receipt["returnItems"]:
        vendor_item_id = str(item["vendorItemId"])
        count = int(item["cancelCount"])
        if count < 0:
            raise ValueError("취소 수량 오류")
        boxes = groups.setdefault(vendor_item_id, {})
        box = str(item.get("shipmentBoxId") or "")
        boxes[box] = boxes.get(box, 0) + count
    return [{
        "claim_key": f"{receipt['receiptId']}:{vendor_item_id}",
        "receipt_id": str(receipt["receiptId"]),
        "order_id": str(receipt["orderId"]),
        "vendor_item_id": vendor_item_id,
        "claim_type": receipt.get("receiptType", ""),
        "claim_status": receipt.get("receiptStatus", ""),
        "quantity": sum(boxes.values()),
        "shipment_quantities": json.dumps(boxes, sort_keys=True) if any(boxes) else None,
        "created_at": to_kst_iso(receipt["createdAt"]),
        "source": source,
        "updated_at": updated_at,
    } for vendor_item_id, boxes in groups.items()]


def _epoch_millis(value) -> int:
    """결제일시(epoch 밀리초). 숫자 또는 숫자로만 된 문자열("1796083200000")을 받는다."""
    if isinstance(value, bool):
        raise ValueError("주문번호 또는 결제일시 형식이 올바르지 않아요.")
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isascii() and value.strip().isdigit():
        return int(value.strip())
    raise ValueError("주문번호 또는 결제일시 형식이 올바르지 않아요.")


def rocket_growth_order_rows(record: dict, updated_at: str, source: str = "rocket_growth_api") -> list[dict]:
    """로켓그로스 주문 → 주문 표. source: 실제는 rocket_growth_api, 연습 모드는 mock_rocket_growth."""
    order_id = str(record["orderId"])
    shipment_id = f"rg:{order_id}"
    paid_at = _epoch_millis(record["paidAt"])
    if not order_id.isascii() or not order_id.isdigit() or not 1_000_000_000_000 <= paid_at < 10_000_000_000_000:
        raise ValueError("주문번호 또는 결제일시 형식이 올바르지 않아요.")
    ordered_at = to_kst_iso(datetime.fromtimestamp(paid_at / 1000, tz=KST))
    rows: dict[str, dict] = {}
    items = record["orderItems"]
    if not isinstance(items, list) or not items:
        raise ValueError("주문 상품 목록이 비어 있어요.")
    for item in items:
        option_id = str(item["vendorItemId"])
        quantity = item["salesQuantity"]
        try:
            # 문서에는 salesPrice 로 적힌 곳도 있어 unitSalesPrice 가 없으면 그 값을 쓴다.
            raw_price = item.get("unitSalesPrice")
            price = Decimal(str(item["salesPrice"] if raw_price is None else raw_price))
        except InvalidOperation as exc:
            raise ValueError("상품 단가를 확인할 수 없어요.") from exc
        if (not option_id.isascii() or not option_id.isdigit() or type(quantity) is not int or quantity <= 0
                or item["currency"] != "KRW" or not price.is_finite() or price < 0
                or price > 9_007_199_254_740_991 or price != price.to_integral_value()):
            raise ValueError("옵션, 수량, 단가 또는 통화를 확인할 수 없어요.")
        if option_id not in rows:
            rows[option_id] = {
                "order_item_key": f"{shipment_id}:{option_id}", "order_id": order_id,
                "shipment_box_id": shipment_id, "vendor_item_id": option_id,
                "product_name": str(item.get("productName") or ""), "ordered_at": ordered_at,
                "status": "", "quantity": 0, "order_amount": 0, "source": source,
                "updated_at": updated_at,
            }
        row = rows[option_id]
        row["quantity"] += quantity
        row["order_amount"] += int(price) * quantity
    return list(rows.values())


def _signed(value, refund: bool) -> int:
    """환불은 항상 빼는 값이 되게 한다. 쿠팡 예시에는 REFUND 금액이 양수로 나오기도 하고,
    음수로 오는 경우도 있으므로 부호를 하나로 맞춘다."""
    number = int(value or 0)
    return -abs(number) if refund else number


def sale_rows(record: dict, source: str, updated_at: str) -> list[dict]:
    # 이 값은 거래 ID가 아닌 대조 묶음이다. 같은 묶음의 각 줄은 Store에서 보존한다.
    kind = str(record.get("saleType", "SALE")).upper()
    refund = kind == "REFUND"
    base = {
        "order_id": str(record["orderId"]),
        "sale_type": kind,
        "sale_date": record.get("saleDate"),
        "recognition_date": record["recognitionDate"],
        "settlement_date": record.get("settlementDate"),
        "source": source,
        "updated_at": updated_at,
    }
    rows = []
    for item in record.get("items", []):
        vendor_item_id = str(item["vendorItemId"])
        rows.append({
            **base,
            "sale_key": f"{base['order_id']}:{base['sale_type']}:{vendor_item_id}:{base['recognition_date']}",
            "vendor_item_id": vendor_item_id,
            "product_name": item.get("vendorItemName", ""),
            "quantity": _signed(item.get("quantity", 0), refund),
            "sale_amount": _signed(item.get("saleAmount", 0), refund),
            "seller_discount": _signed(int(item.get("sellerDiscountCoupon", 0) or 0)
                                       + int(item.get("downloadableCoupon", 0) or 0), refund),
            "service_fee": _signed(int(item.get("serviceFee", 0) or 0)
                                   + int(item.get("serviceFeeVat", 0) or 0), refund),
            "settlement_amount": _signed(item.get("settlementAmount", 0), refund),
        })
    delivery = record.get("deliveryFee")
    if delivery and int(delivery.get("amount", 0)):
        rows.append({
            **base,
            "sale_key": f"{base['order_id']}:{base['sale_type']}:DELIVERY:{base['recognition_date']}",
            "vendor_item_id": "DELIVERY",
            "product_name": "배송비",
            "quantity": 0,
            "sale_amount": _signed(delivery.get("amount", 0), refund),
            "seller_discount": 0,
            "service_fee": _signed(int(delivery.get("fee", 0) or 0)
                                   + int(delivery.get("feeVat", 0) or 0), refund),
            "settlement_amount": _signed(delivery.get("settlementAmount", 0), refund),
        })
    return rows


def fee_rate_rows(record: dict, source: str, updated_at: str) -> list[dict]:
    """매출내역의 옵션별 판매수수료율(serviceFeeRatio, %, 부가세 별도)을 모은다.
    쿠팡이 실제로 적용한 값이라 사용자가 수수료율을 몰라도 장부가 옵션별로 알 수 있다.
    반품(REFUND) 줄과 비율을 알 수 없는 줄은 건너뛴다.

    serviceFeeRatio 가 응답에 없으면(공개 자료로는 이 필드가 확인되지 않음) 추정값으로
    serviceFee(부가세 별도) / saleAmount × 100 을 소수 첫째 자리까지 반올림해 쓴다
    (원 단위 반올림 때문에 10.79·10.80처럼 줄이 갈라지지 않게).
    saleAmount 가 0 이하이면 계산하지 않는다. 추정값도 같은 표에 같은 방식으로 저장한다."""
    if str(record.get("saleType", "SALE")).upper() != "SALE":
        return []
    day = str(record.get("saleDate") or record["recognitionDate"])[:10]
    rows: dict[tuple[str, float], dict] = {}
    for item in record.get("items", []):
        ratio = item.get("serviceFeeRatio")
        if ratio is None:
            ratio = _derived_fee_ratio(item)
        if isinstance(ratio, bool) or not isinstance(ratio, (int, float)) or not 0 <= ratio <= 100:
            continue
        vendor_item_id = str(item["vendorItemId"])
        if not vendor_item_id.isdigit():
            continue
        fee_pct = round(float(ratio), 2)
        rows[(vendor_item_id, fee_pct)] = {
            "vendor_item_id": vendor_item_id, "fee_pct": fee_pct, "first_seen": day, "last_seen": day,
            "source": source, "updated_at": updated_at,
        }
    return list(rows.values())


def _plain_number(value):
    """정수·실수만 숫자로 본다(참/거짓, 문자열은 아님)."""
    return not isinstance(value, bool) and isinstance(value, (int, float))


def _derived_fee_ratio(item: dict):
    """추정값(쿠팡이 준 비율이 아님): serviceFee / saleAmount × 100, 소수 첫째 자리.
    수수료가 원 단위로 반올림돼 있어 둘째 자리까지 쓰면 같은 옵션이 10.79·10.80 두 줄로 갈라진다.
    둘 중 하나라도 숫자가 아니거나 판매액이 0 이하면 None."""
    fee, amount = item.get("serviceFee"), item.get("saleAmount")
    if not _plain_number(fee) or not _plain_number(amount) or amount <= 0:
        return None
    return round(fee / amount * 100, 1)


def payout_row(record: dict, source: str, updated_at: str) -> dict:
    return {
        "payout_key": f"{record['settlementType']}:{record['settlementDate']}:{record['revenueRecognitionDateFrom']}",
        "settlement_type": record["settlementType"],
        "settlement_date": record["settlementDate"],
        "recognition_from": record["revenueRecognitionDateFrom"],
        "recognition_to": record["revenueRecognitionDateTo"],
        "total_sale": int(record.get("totalSale", 0)),
        "service_fee": int(record.get("serviceFee", 0)),
        "deduction_amount": int(record.get("deductionAmount", 0)),
        "final_amount": int(record.get("finalAmount", 0)),
        "status": record.get("status", ""),
        "source": source,
        "updated_at": updated_at,
    }


def rg_inventory_row(record: dict, source: str, updated_at: str) -> dict:
    details = record.get("inventoryDetails") or {}
    sales = record.get("salesCountMap") or {}
    external = record.get("externalSkuId")
    return {
        "vendor_item_id": str(record["vendorItemId"]),
        "external_sku_id": "" if external is None else str(external),
        "orderable_quantity": int(details.get("totalOrderableQuantity", 0) or 0),
        "sales_last_30_days": int(sales.get("SALES_COUNT_LAST_THIRTY_DAYS", 0) or 0),
        "source": source,
        "updated_at": updated_at,
    }
