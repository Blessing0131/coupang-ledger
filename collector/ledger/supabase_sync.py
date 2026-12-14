"""Supabase 동기화.

- 올리기: 이번 수집에서 바뀐 줄(주문·취소반품·매출·지급), 상품 목록, 실행 이력, 상태 값.
  처음 연결했을 때는 로컬에 있는 모든 줄을 한 번 올린다.
- 내려받기: 원가와 비용. 휴대폰 장부 화면에서 입력하므로 Supabase가 원본이다.

Secret key는 이 PC의 .env 에만 둔다. 화면 앱에는 넣지 않는다.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable, Protocol

from .store import Store

BATCH = 500
SYNC_TABLES = {
    "orders": "order_item_key",
    "claims": "claim_key",
    "sales": "sale_key",
    "payouts": "payout_key",
}


class SupabaseError(Exception):
    pass


def missing_column(exc: SupabaseError) -> bool:
    """장부 서버 표에 그 칸이 없다는 오류(PostgREST PGRST204, Postgres 42703). 새 SQL 실행 전이라는 뜻."""
    text = str(exc)
    return "PGRST204" in text or "42703" in text


class Transport(Protocol):
    def __call__(self, method: str, path: str, params: dict, body: object | None,
                 headers: dict) -> object: ...


def http_transport(base_url: str, key: str, timeout: float = 30.0) -> Transport:
    base = base_url.rstrip("/")

    def call(method: str, path: str, params: dict, body: object | None, headers: dict) -> object:
        query = urllib.parse.urlencode(params)
        url = f"{base}/rest/v1/{path}" + (f"?{query}" if query else "")
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        request = urllib.request.Request(url, data=data, method=method, headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",   # 새 sb_secret 키도 apikey 와 같은 값이면 허용된다
            "Content-Type": "application/json",
            **headers,
        })
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise SupabaseError(f"Supabase {exc.code}: {detail}") from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            raise SupabaseError(f"Supabase 연결 실패: {exc}") from exc

    return call


class SupabaseSync:
    def __init__(self, transport: Transport | Callable) -> None:
        self.call = transport

    # ---------- 기본 동작 ----------

    def upsert(self, table: str, rows: list[dict], on_conflict: str) -> int:
        for start in range(0, len(rows), BATCH):
            self.call("POST", table, {"on_conflict": on_conflict}, rows[start:start + BATCH],
                      {"Prefer": "resolution=merge-duplicates,return=minimal"})
        return len(rows)

    def select_all(self, table: str, columns: str = "*", order: str | None = None,
                   filters: dict | None = None) -> list[dict]:
        rows: list[dict] = []
        offset = 0
        while True:
            params = {"select": columns, "limit": 1000, "offset": offset, **(filters or {})}
            if order:
                params["order"] = order
            page = self.call("GET", table, params, None, {}) or []
            rows.extend(page)
            if len(page) < 1000:
                return rows
            offset += 1000

    # ---------- 올리기 ----------

    def push(self, store: Store, run_started_at: str | None) -> dict:
        """성공한 마지막 업로드 이후에 갱신된 줄을 다시 보낸다."""
        last_push = store.get_state("supabase_pushed")
        counts = {}
        for table, key in SYNC_TABLES.items():
            if last_push is None or run_started_at is None:
                rows = store.conn.execute(f"SELECT * FROM {table}").fetchall()
            else:
                rows = store.conn.execute(f"SELECT * FROM {table} WHERE updated_at = ? OR (updated_at > ? AND updated_at < ?)",
                                          (run_started_at, last_push, run_started_at)).fetchall()
            counts[table] = self.upsert(table, [dict(r) for r in rows], key)

        try:
            counts["rg_inventory"] = self.push_rg_inventory(store)
        except SupabaseError as exc:   # 있으면 좋은 자료: 서버가 잠시 멈춰도 주문·매출 올리기는 계속한다
            counts["rg_inventory"] = 0
            counts["rg_inventory_failed"] = 1
            print(f"로켓그로스 재고 올리기 건너뜀: {exc}")
        products = [dict(r) for r in store.conn.execute("SELECT * FROM products")]
        counts["products"] = self.upsert("products", products, "vendor_item_id")
        counts["sync_runs"] = self.push_runs(store)
        return counts

    def push_rg_inventory(self, store: Store) -> int:
        """로켓그로스 재고를 올린다. 장부 서버에 표가 아직 없으면(새 schema.sql 을 안 돌림)
        다른 표 올리기는 막지 않고 0을 돌려준다."""
        rows = [dict(r) for r in store.conn.execute("SELECT * FROM rg_inventory")]
        if not rows:
            return 0
        try:
            return self.upsert("rg_inventory", rows, "vendor_item_id")
        except SupabaseError as exc:
            text = str(exc)
            if "rg_inventory" in text or "PGRST205" in text or "42P01" in text:
                print("로켓그로스 재고는 아직 장부 서버에 올리지 못했어요. Supabase 에서 새 schema.sql 을 한 번 실행해 주세요.")
                return 0
            raise

    def push_fee_rates(self, store: Store) -> int:
        """옵션별 수수료율을 올린다. 표가 아직 없는 장부 서버(selling_costs.sql 실행 전)는 건너뛴다."""
        rows = [dict(r) for r in store.conn.execute(
            "SELECT vendor_item_id, fee_pct, first_seen, last_seen, source, updated_at FROM option_fee_rates")]
        if not rows:
            return 0
        try:
            return self.upsert("option_fee_rates", rows, "vendor_item_id,fee_pct,source")
        except SupabaseError as exc:
            if "PGRST205" in str(exc) or "42P01" in str(exc):
                return 0
            raise

    def push_fx(self, store: Store) -> int:
        """시장 환율을 fx_daily 에 source='market' 으로 올린다. 사용자가 직접 넣은 환율(manual)은 다른 줄이라 덮지 않는다.
        표가 아직 없는 장부 서버(cost_basis.sql 실행 전)는 건너뛰고, 다음에 다시 올리도록 남겨 둔다."""
        rows = store.conn.execute(
            "SELECT day, krw_per_cny, provider, fetched_at FROM fx_daily WHERE pending_upload=1 ORDER BY day").fetchall()
        if not rows:
            return 0
        body = [{"day": r["day"], "source": "market", "krw_per_cny": r["krw_per_cny"], "provider": r["provider"],
                 "saved_at": r["fetched_at"]} for r in rows]
        try:
            self.upsert("fx_daily", body, "day,source")
        except SupabaseError as exc:
            if "PGRST205" in str(exc) or "42P01" in str(exc):
                return 0
            raise
        with store.conn:
            store.conn.executemany("UPDATE fx_daily SET pending_upload=0 WHERE day=? AND fetched_at=?",
                                   [(r["day"], r["fetched_at"]) for r in rows])
        return len(rows)

    def push_runs(self, store: Store, limit: int = 30) -> int:
        runs = []
        for r in store.recent_runs(limit):
            row = dict(r)
            row["counts_json"] = json.loads(row["counts_json"]) if row["counts_json"] else None
            runs.append(row)
        return self.upsert("sync_runs", runs, "run_id")

    # namhae_stock.sql 로 더한 칸. 장부 서버에 아직 없으면(그 SQL 실행 전) 이 칸만 빼고 올린다.
    NAMHAE_ORDER_EXTRA = ("ordered_on", "status_changed_at")
    NAMHAE_ITEM_EXTRA = ("quantity", "unit_price_cny", "price_from_total", "option_text", "item_url", "status_changed_at")

    def push_namhae(self, store: Store) -> int:
        """두 표의 업로드가 모두 성공한 주문만 완료 처리한다.
        수량·단가 같은 새 칸이 장부 서버에 없으면(namhae_stock.sql 실행 전) 그 칸만 빼고 올린다. 다음 수집 때 다시 조회하므로
        SQL 을 실행한 뒤에는 새 칸도 올라간다."""
        orders = [dict(row) for row in store.conn.execute(
            "SELECT order_no, order_status, shipping_amount, shipping_payment_status, updated_at, ordered_on, status_changed_at "
            "FROM namhae_orders WHERE pending_upload=1 ORDER BY order_no"
        )]
        if not orders:
            return 0
        items = []
        for row in store.conn.execute(
            "SELECT i.* FROM namhae_order_items i JOIN namhae_orders o USING (order_no) "
            "WHERE o.pending_upload=1 ORDER BY i.order_no, i.pro_no"
        ):
            item = dict(row)
            if item.get("price_from_total") is not None:
                item["price_from_total"] = bool(item["price_from_total"])
            items.append(item)
        try:
            self.upsert("namhae_orders", orders, "order_no")
            self.upsert("namhae_order_items", items, "order_no,pro_no")
        except SupabaseError as exc:
            if not missing_column(exc):
                raise
            print("남해운송 수량·단가 칸이 아직 장부 서버에 없어 그 칸은 빼고 올렸어요. "
                  "Supabase SQL Editor에서 supabase/namhae_stock.sql 을 한 번 실행해 주세요.")
            self.upsert("namhae_orders", [{k: v for k, v in o.items() if k not in self.NAMHAE_ORDER_EXTRA} for o in orders],
                        "order_no")
            self.upsert("namhae_order_items", [{k: v for k, v in i.items() if k not in self.NAMHAE_ITEM_EXTRA} for i in items],
                        "order_no,pro_no")
        with store.conn:
            store.conn.executemany(
                "UPDATE namhae_orders SET pending_upload=0 WHERE order_no=? AND updated_at=?",
                [(row["order_no"], row["updated_at"]) for row in orders],
            )
        return len(orders)

    def push_state(self, values: dict[str, str], now: str) -> None:
        rows = [{"key": k, "value": v, "updated_at": now} for k, v in values.items()]
        self.upsert("app_state", rows, "key")

    # ---------- 내려받기 ----------

    def pull_costs_and_expenses(self, store: Store) -> dict:
        costs = self.select_all("product_costs", "vendor_item_id,unit_cost,effective_from,created_at")
        expenses = self.select_all("expenses", "id,expense_date,category,amount,memo,created_at")
        with store.conn:
            store.conn.execute("DELETE FROM product_costs")
            store.conn.executemany(
                "INSERT INTO product_costs (vendor_item_id, unit_cost, effective_from, created_at) "
                "VALUES (?, ?, ?, ?)",
                [(c["vendor_item_id"], int(c["unit_cost"]), str(c["effective_from"])[:10],
                  c.get("created_at") or "") for c in costs])
            store.conn.execute("DELETE FROM expenses")
            store.conn.executemany(
                "INSERT INTO expenses (id, expense_date, category, amount, memo, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [(e["id"], str(e["expense_date"])[:10], e["category"], int(e["amount"]),
                  e.get("memo"), e.get("created_at") or "") for e in expenses])
        return {"product_costs": len(costs), "expenses": len(expenses)}

    def pull_inventory_sale_costs(self, store: Store) -> int:
        try:
            rows = self.select_all("inventory_sale_costs", "sale_key,quantity,cost_amount", order="sale_key")
        except SupabaseError as exc:
            # 매입·재고 SQL을 설치하기 전의 서버도 기존 장부에서 쓸 수 있다.
            if "PGRST205" in str(exc) or "42P01" in str(exc):
                return 0
            raise
        with store.conn:
            store.conn.execute("DELETE FROM inventory_sale_costs")
            store.conn.executemany(
                "INSERT INTO inventory_sale_costs VALUES (?, ?, ?)",
                [(r["sale_key"], int(r["quantity"]), int(r["cost_amount"])) for r in rows],
            )
        return len(rows)

    def push_local_costs(self, store: Store) -> int:
        """로컬에만 있는 원가(예: 명령어로 입력한 원가)를 올린다."""
        rows = [dict(r) for r in store.conn.execute(
            "SELECT vendor_item_id, unit_cost, effective_from FROM product_costs")]
        return self.upsert("product_costs", rows, "vendor_item_id,effective_from")
