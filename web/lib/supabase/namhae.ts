import type { NamhaeItemRow, NamhaeOrderRow, ProductLink, PurchaseLine, StatusRule } from "../namhae-stock";
import { fetchAllIfExists } from "./read";
import type { signedInClient } from "./server";

type Client = Awaited<ReturnType<typeof signedInClient>>;

export type NamhaeStock = {
  /** namhae_stock.sql 을 실행했는지(상품 연결·상태 규칙·매입 줄 출처 표가 있는지) */
  installed: boolean;
  orders: NamhaeOrderRow[];
  items: NamhaeItemRow[];
  links: ProductLink[];
  rules: StatusRule[];
  lines: PurchaseLine[];
};

/** 남해운송 주문·상품과 연결 자료. 표가 없으면 빈 목록(설치 안내는 화면에서). 수량·단가 칸은 SQL 실행 뒤에만 채워진다. */
export async function loadNamhaeStock(db: Client): Promise<NamhaeStock> {
  const [orders, items, links, rules, lines] = await Promise.all([
    fetchAllIfExists<NamhaeOrderRow>((a, b) => db.from("namhae_orders").select("*").order("order_no", { ascending: false }).range(a, b)),
    fetchAllIfExists<NamhaeItemRow>((a, b) => db.from("namhae_order_items").select("*").order("order_no").order("pro_no").range(a, b)),
    fetchAllIfExists<ProductLink>((a, b) => db.from("namhae_product_links").select("product_code,sku,memo").order("product_code").range(a, b)),
    fetchAllIfExists<StatusRule>((a, b) => db.from("namhae_status_rules").select("status_text,location,kind,guessed,memo").order("status_text").range(a, b)),
    fetchAllIfExists<PurchaseLine>((a, b) => db.from("namhae_purchase_lines").select("*").order("purchase_id").order("line_no").range(a, b)),
  ]);
  return {
    installed: links !== null && rules !== null && lines !== null,
    orders: orders ?? [], items: items ?? [], links: links ?? [], rules: rules ?? [], lines: lines ?? [],
  };
}
