from datetime import date

from ledger.export import build_snapshot
from ledger.normalize import order_rows, claim_rows, sale_rows
from ledger.store import Store

DAY = "2026-11-30"
NEXT = "2026-12-01"


def sale(amount, day=NEXT, kind="REFUND", qty=1):
    return sale_rows(dict(orderId=1, saleType=kind, recognitionDate=day, saleDate=DAY,
                          items=[dict(vendorItemId=2, quantity=qty, saleAmount=amount,
                                      settlementAmount=amount)]), "api", "t")


def test_split():
    db = Store(":memory:")
    for box in [10, 20]:
        db.upsert("orders", order_rows(dict(orderId=1, shipmentBoxId=box, orderedAt=DAY+"T12:00:00+09:00",
                  orderItems=[dict(vendorItemId=2, shippingCount=1, orderPrice=10000)]), "api", "t"))
    db.upsert("claims", claim_rows(dict(orderId=1, receiptId=5, receiptStatus="RETURNS_COMPLETED",
              createdAt=NEXT+"T12:00:00+09:00", returnItems=[dict(vendorItemId=2, cancelCount=1)]), "api", "t"))
    snap = build_snapshot(db, date(2026, 12, 3), "live")
    assert snap["summaries"]["2026-11"]["orderNet"] == 10000
    assert snap["daily"]["2026-11"][-1]["orders"] == 10000


def test_repeat_refunds():
    db = Store(":memory:")
    for batch in [sale(4000)+sale(6500), sale(6500)+sale(4000)]:
        db.upsert("sales", batch)
        assert tuple(db.conn.execute("select count(*),sum(settlement_amount) from sales").fetchone()) == (2, -10500)
    for _ in range(2):
        db.upsert("sales", sale(6500)+sale(4000)+sale(4000))
        assert tuple(db.conn.execute("select count(*),sum(settlement_amount) from sales").fetchone()) == (3, -14500)


def test_original_cost():
    db = Store(":memory:")
    db.upsert("sales", sale(20000, DAY, "SALE", 2)+sale(10000))
    db.set_cost("2", 3000, DAY, "t")
    db.set_cost("2", 5500, NEXT, "t")
    snap = build_snapshot(db, date(2026, 12, 3), "live")
    assert snap["summaries"]["2026-11"]["profit"] == 14000
    assert snap["summaries"]["2026-12"]["profit"] == -7000
    db.conn.execute("delete from product_costs where effective_from=?", (DAY,))
    assert build_snapshot(db, date(2026, 12, 3), "live")["products"]["2026-12"][0]["profit"] is None


def test_shipment_prices_and_zero_cancel():
    db = Store(":memory:")
    for box, amount in [(10,10000),(20,16000)]:
        db.upsert("orders",order_rows(dict(orderId=1,shipmentBoxId=box,orderedAt=DAY,
            orderItems=[dict(vendorItemId=2,shippingCount=1,orderPrice=amount)]),"api","t"))
    receipt = dict(orderId=1,receiptId=7,receiptStatus="RETURNS_COMPLETED",createdAt=NEXT,
                   returnItems=[dict(vendorItemId=2,shipmentBoxId=20,purchaseCount=2,cancelCount=1)])
    db.upsert("claims",claim_rows(receipt,"api","t"))
    assert build_snapshot(db,date(2026,12,3),"live")["summaries"]["2026-11"]["orderNet"] == 10000
    receipt["returnItems"][0]["cancelCount"]=0
    assert claim_rows(receipt,"api","t")[0]["quantity"]==0


def test_migrate_backup_restore(tmp_path):
    import sqlite3
    from ledger.store import SCHEMA_PATH
    path = tmp_path/"old.sqlite3"
    original = sqlite3.connect(path)
    original.executescript("\n".join(line for line in SCHEMA_PATH.read_text(encoding="utf8").splitlines()
                                     if "shipment_quantities" not in line))
    original.execute("insert into claims values ('7:2','7','1','2','RETURN','RETURNS_COMPLETED',1,'t','api','t')")
    original.commit()
    original.close()
    for _ in range(2):
        db = Store(str(path))
        assert tuple(db.conn.execute("select quantity,shipment_quantities from claims").fetchone()) == (1,None)
        db.close()
    backup, = tmp_path.glob("before-claims-*.sqlite3")
    source=sqlite3.connect(backup)
    restored=sqlite3.connect(tmp_path/"restored.sqlite3")
    source.backup(restored)
    assert restored.execute("pragma integrity_check").fetchone()[0]=="ok"
    assert restored.execute("select quantity from claims").fetchone()[0]==1
    assert len(restored.execute("pragma table_info(claims)").fetchall())==10
    source.close()
    restored.close()


def test_v5_money_and_multiple_boxes():
    order = dict(orderId=1,shipmentBoxId=10,orderedAt=DAY,orderItems=[dict(vendorItemId=2,shippingCount=1,
        orderPrice=dict(currencyCode="KRW",units=12000,nanos=0),discountPrice=dict(currencyCode="KRW",units=2000,nanos=0))])
    assert order_rows(order,"api","t")[0]["order_amount"] == 10000
    rows=claim_rows(dict(orderId=1,receiptId=7,createdAt=NEXT,returnItems=[
        dict(vendorItemId=2,shipmentBoxId=box,cancelCount=1) for box in [10,20]]),"api","t")
    assert len(rows)==1 and rows[0]["quantity"]==2


def test_documented_request_versions():
    from unittest.mock import Mock
    from ledger.coupang_client import CoupangClient
    client = object.__new__(CoupangClient)
    client.vendor_id = "example"
    client._get = Mock()
    client.list_ordersheets(date(2026,11,1),date(2026,11,30),"ACCEPT")
    path,query = client._get.call_args.args
    assert "/v5/" in path and query["createdAtFrom"]=="2026-11-01+09:00"
    client.list_return_requests(date(2026,11,1),date(2026,11,30))
    path,query = client._get.call_args.args
    assert "/v6/" in path and query["createdAtTo"]=="2026-11-30T23:59"
