"""장부 저장소. 지금은 로컬 SQLite, 다음 단계에서 같은 표 구조로 Supabase에 올린다.

모든 쓰기는 기본 키 기준 덮어쓰기(upsert)라서 같은 기간을 몇 번 가져와도 줄이 늘지 않는다.
"""

from __future__ import annotations

from collections import defaultdict, deque
import json
import sqlite3
import tempfile
from datetime import date
from pathlib import Path

from .namhae_client import NamhaeOrder

SCHEMA_PATH = Path(__file__).with_name("schema_sqlite.sql")

# 장부에서 실제로 빼는 취소·반품 상태. 나머지는 아직 끝나지 않은 접수로 본다.
COMPLETED_CLAIMS = {"CANCEL_COMPLETED", "RETURNS_COMPLETED", "CANCEL", "RETURNS_COMPLETE"}

PRIMARY_KEYS = {
    "orders": "order_item_key",
    "claims": "claim_key",
    "sales": "sale_key",
    "payouts": "payout_key",
    "namhae_orders": "order_no",
    "namhae_order_items": "order_no,pro_no",
}

PRIMARY_KEYS["rg_inventory"] = "vendor_item_id"   # 로켓그로스 재고

# 예전 버전이 만든 PC 장부 파일에 나중에 더한 칸(CREATE TABLE IF NOT EXISTS 는 칸을 더하지 않으므로 여기서 더한다).
ADDED_COLUMNS = {
    "namhae_orders": (("ordered_on", "TEXT"), ("status_changed_at", "TEXT")),
    "namhae_order_items": (("quantity", "INTEGER"), ("unit_price_cny", "TEXT"), ("price_from_total", "INTEGER"),
                           ("option_text", "TEXT"), ("item_url", "TEXT"), ("status_changed_at", "TEXT")),
}


class Store:
    def __init__(self, path: str) -> None:
        self.path = path
        self.conn = sqlite3.connect(path)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        if "shipment_quantities" not in {r["name"] for r in self.conn.execute("PRAGMA table_info(claims)")}:
            # 구버전 DB만 최초 한 번 복사한다. 기존 백업을 덮어쓰지 않는다.
            with tempfile.NamedTemporaryFile(dir=Path(path).parent, prefix="before-claims-", suffix=".sqlite3",
                                             delete=False) as backup:
                backup_path = backup.name
            dest = sqlite3.connect(backup_path)
            try:
                self.conn.backup(dest)
                if dest.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise sqlite3.DatabaseError("백업 검증 실패")
            finally:
                dest.close()
            self.conn.execute("ALTER TABLE claims ADD COLUMN shipment_quantities TEXT")
        self._add_missing_columns()

    def _add_missing_columns(self) -> None:
        for table, columns in ADDED_COLUMNS.items():
            have = {row[1] for row in self.conn.execute(f"PRAGMA table_info({table})")}
            for name, kind in columns:
                if name not in have:
                    self.conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    # ---------- 덮어쓰기 ----------

    def upsert(self, table: str, rows: list[dict]) -> int:
        if not rows:
            return 0
        if table == "sales":
            rows = self._sale_slots(rows)
        key = PRIMARY_KEYS[table]
        key_columns = key.split(",")
        columns = list(rows[0].keys())
        placeholders = ", ".join("?" for _ in columns)
        updates = ", ".join(f"{c}=excluded.{c}" for c in columns if c not in key_columns)
        sql = (f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({placeholders}) "
               f"ON CONFLICT({key}) DO UPDATE SET {updates}")
        self.conn.executemany(sql, [tuple(r[c] for c in columns) for r in rows])
        return len(rows)

    def _sale_slots(self, rows: list[dict]) -> list[dict]:
        """매출 응답 전체를 한 번에 비교한다. 기존 키와 재고 연결은 바꾸지 않는다.

        같은 내용도 한 응답에 N줄이면 N개 보존한다. 재조회 때는 기존 같은 줄을
        한 번씩만 소비한다. 수정인지 신규인지 모르는 다른 금액은 대조용으로 남긴다.
        """
        fields = ("source", "sale_date", "quantity", "sale_amount", "seller_discount",
                  "service_fee", "settlement_amount")
        def evidence(row):
            return tuple(row.get(k) for k in fields)

        existing = defaultdict(deque)
        used = set()
        days = [r["recognition_date"] for r in rows]
        for old in self.conn.execute("SELECT * FROM sales WHERE recognition_date BETWEEN ? AND ? "
                                     "ORDER BY sale_key", (min(days), max(days))):
            key = old["sale_key"]
            used.add(key)
            existing[key.split("#review:")[0], evidence(dict(old))].append(key)
        result = []
        for row in rows:
            base = row["sale_key"]
            matches = existing[base, evidence(row)]
            if matches:
                key = matches.popleft()
            else:
                key = base
                i = 1
                while key in used:
                    i += 1
                    key = f"{base}#review:{i}"
            used.add(key)
            result.append({**row, "sale_key": key})
        return result

    def save_namhae_order(self, order: NamhaeOrder, updated_at: str) -> None:
        with self.conn:
            self.upsert("namhae_orders", [{
                "order_no": order.order_no,
                "order_status": order.order_status,
                "shipping_amount": order.shipping_amount,
                "shipping_payment_status": order.shipping_payment_status,
                "updated_at": updated_at,
                "pending_upload": 1,
                "ordered_on": order.ordered_on,
                "status_changed_at": order.status_changed_at,
            }])
            self.upsert("namhae_order_items", [
                {**item, "price_from_total": None if item.get("price_from_total") is None else int(item["price_from_total"]),
                 "order_no": order.order_no, "updated_at": updated_at}
                for item in order.items
            ])

    def record_fee_rates(self, rows: list[dict]) -> int:
        """같은 옵션·비율은 처음 본 날과 마지막 본 날만 넓힌다."""
        self.conn.executemany(
            "INSERT INTO option_fee_rates (vendor_item_id, fee_pct, first_seen, last_seen, source, updated_at) "
            "VALUES (:vendor_item_id, :fee_pct, :first_seen, :last_seen, :source, :updated_at) "
            "ON CONFLICT(vendor_item_id, fee_pct, source) DO UPDATE SET "
            "first_seen=min(first_seen, excluded.first_seen), last_seen=max(last_seen, excluded.last_seen), "
            "updated_at=excluded.updated_at",
            rows,
        )
        return len(rows)

    def record_fx(self, rates: dict[str, float], provider: str, fetched_at: str) -> int:
        """날짜별 시장 환율을 저장한다. 값이 바뀐 날만 다시 올리도록 표시한다."""
        with self.conn:
            self.conn.executemany(
                "INSERT INTO fx_daily (day, krw_per_cny, provider, fetched_at, pending_upload) VALUES (?, ?, ?, ?, 1) "
                "ON CONFLICT(day) DO UPDATE SET krw_per_cny=excluded.krw_per_cny, provider=excluded.provider, "
                "fetched_at=excluded.fetched_at, pending_upload=CASE WHEN fx_daily.krw_per_cny <> excluded.krw_per_cny "
                "OR fx_daily.provider <> excluded.provider THEN 1 ELSE fx_daily.pending_upload END",
                [(day, rate, provider, fetched_at) for day, rate in sorted(rates.items())],
            )
        return len(rates)

    def touch_products(self, rows: list[dict], seen_on: str) -> None:
        for row in rows:
            if row["vendor_item_id"] == "DELIVERY":
                continue
            self.conn.execute(
                "INSERT INTO products (vendor_item_id, product_name, first_seen, last_seen) "
                "VALUES (?, ?, ?, ?) ON CONFLICT(vendor_item_id) DO UPDATE SET "
                "product_name=excluded.product_name, last_seen=max(last_seen, excluded.last_seen)",
                (row["vendor_item_id"], row["product_name"], seen_on, seen_on),
            )

    # ---------- 원가 ----------

    def set_cost(self, vendor_item_id: str, unit_cost: int, effective_from: str, now: str) -> None:
        self.conn.execute(
            "INSERT INTO product_costs (vendor_item_id, unit_cost, effective_from, created_at) "
            "VALUES (?, ?, ?, ?) ON CONFLICT(vendor_item_id, effective_from) "
            "DO UPDATE SET unit_cost=excluded.unit_cost, created_at=excluded.created_at",
            (vendor_item_id, unit_cost, effective_from, now),
        )
        self.conn.commit()

    def cost_on(self, vendor_item_id: str, day: str) -> int | None:
        row = self.conn.execute(
            "SELECT unit_cost FROM product_costs WHERE vendor_item_id=? AND effective_from<=? "
            "ORDER BY effective_from DESC LIMIT 1",
            (vendor_item_id, day),
        ).fetchone()
        return None if row is None else int(row["unit_cost"])

    def sale_cost(self, sale: sqlite3.Row) -> tuple[int, int] | None:
        """실제 출고가 확정된 판매의 총원가와 표시용 개당 원가. 나머지는 입력 원가를 쓴다."""
        quantity = int(sale["quantity"])
        if quantity:
            row = self.conn.execute(
                "SELECT cost_amount FROM inventory_sale_costs WHERE sale_key=? AND quantity=?",
                (sale["sale_key"], quantity),
            ).fetchone()
            if row is not None:
                cost = int(row["cost_amount"])
                return cost, (2 * abs(cost) + abs(quantity)) // (2 * abs(quantity))
        if sale["sale_type"] == "REFUND" or quantity < 0:
            args = (sale["order_id"], sale["vendor_item_id"], sale["source"], sale["recognition_date"])
            originals = self.conn.execute(
                "SELECT * FROM sales WHERE order_id=? AND vendor_item_id=? AND source=? "
                "AND recognition_date<=? AND sale_type='SALE' AND quantity>0", args).fetchall()
            if len(originals) != 1 or quantity >= 0:
                return None
            original = originals[0]
            cost = self.sale_cost(original)
            total = original["quantity"]
            returned = self.conn.execute(
                "SELECT -sum(quantity) FROM sales WHERE order_id=? AND vendor_item_id=? AND source=? "
                "AND (recognition_date,sale_key)<=(?,?) AND quantity<0", (*args, sale["sale_key"])).fetchone()[0]
            if cost is None or returned > total:
                return None
            def portion(qty):
                return (2 * cost[0] * qty + total) // (2 * total)
            return portion(returned + quantity) - portion(returned), cost[1]
        unit = self.cost_on(sale["vendor_item_id"], sale["recognition_date"])
        return None if unit is None else (unit * quantity, unit)

    # ---------- 실행 이력 ----------

    def start_run(self, run_id: str, mode: str, started_at: str, window_from: str, window_to: str) -> None:
        self.conn.execute(
            "INSERT INTO sync_runs (run_id, mode, started_at, status, window_from, window_to) "
            "VALUES (?, ?, ?, 'running', ?, ?)",
            (run_id, mode, started_at, window_from, window_to),
        )
        self.conn.commit()

    def mark_interrupted_runs(self, current_run_id: str, now: str) -> list[sqlite3.Row]:
        """시작만 있고 끝이 없는 이전 실행을 찾아 '중간에 멈춤'으로 표시한다."""
        stale = self.conn.execute(
            "SELECT * FROM sync_runs WHERE status='running' AND run_id<>?", (current_run_id,)
        ).fetchall()
        for row in stale:
            self.conn.execute(
                "UPDATE sync_runs SET status='interrupted', finished_at=?, "
                "error='종료 기록 없이 멈춤(PC 종료·절전·강제 종료 추정)' WHERE run_id=?",
                (now, row["run_id"]),
            )
        self.conn.commit()
        return stale

    def finish_run(self, run_id: str, finished_at: str, status: str,
                   counts: dict | None = None, error: str | None = None) -> None:
        self.conn.execute(
            "UPDATE sync_runs SET finished_at=?, status=?, counts_json=?, error=? WHERE run_id=?",
            (finished_at, status, json.dumps(counts, ensure_ascii=False) if counts else None,
             error, run_id),
        )
        self.conn.commit()

    def recent_runs(self, limit: int = 10) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM sync_runs ORDER BY started_at DESC, rowid DESC LIMIT ?", (limit,)
        ).fetchall()

    def oldest_open_claim(self, source: str, *, cancel: bool, since: date) -> date | None:
        """아직 완료되지 않은 취소·반품 가운데 가장 이른 접수일."""
        marks = ",".join("?" * len(COMPLETED_CLAIMS))
        row = self.conn.execute(
            "SELECT min(substr(created_at,1,10)) FROM claims WHERE source=? AND (claim_type='CANCEL')=? "
            f"AND claim_status NOT IN ({marks}) AND substr(created_at,1,10)>=?",
            (source, int(cancel), *sorted(COMPLETED_CLAIMS), since.isoformat())).fetchone()
        return date.fromisoformat(row[0]) if row[0] else None

    def last_success(self) -> sqlite3.Row | None:
        return self.conn.execute(
            "SELECT * FROM sync_runs WHERE status='success' "
            "AND coalesce(json_extract(counts_json,'$.upload'),'success')='success' "
            "AND coalesce(json_extract(counts_json,'$.replay'),0)=0 "
            "AND coalesce(json_extract(counts_json,'$.rocket_growth_failed'),0)=0 "
            "ORDER BY started_at DESC LIMIT 1"
        ).fetchone()

    # ---------- 상태 값 ----------

    def set_state(self, key: str, value: str, now: str, *, commit: bool = True) -> None:
        self.conn.execute(
            "INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (key, value, now),
        )
        if commit:
            self.conn.commit()

    def get_state(self, key: str) -> str | None:
        row = self.conn.execute("SELECT value FROM app_state WHERE key=?", (key,)).fetchone()
        return None if row is None else row["value"]
