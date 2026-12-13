/**
 * 남해운송 주문 → 매입·재고 계산(화면에서 직접 계산하지 않고 여기서).
 *
 * - 매입으로 만들지 않은 남해운송 주문, 재고 상품과 연결 안 된 남해운송 상품(알림용)
 * - 남해운송 주문 상품 → 매입 줄 초안(수량·위안 단가가 있으면 채우고 출처 표시)
 * - '남해운송 상태로 옮기기 제안': 매입 묶음(lot)의 지금 위치와 남해운송 상태 규칙(namhae_status_rules)이 가리키는 위치를 비교해
 *   앞으로 옮겨야 하는 것만 제안한다. 뒤로 옮기지 않고, 자동으로 옮기지 않는다(사용자가 하나씩 누름).
 *
 * 타입만 가져온다(테스트에서 Node로 바로 실행하기 위해).
 */
import type { Balance, Location, Lot, Purchase, StockOption } from "./stock";
import { namhaeProductKey, type DraftLine } from "./namhae-format.ts";

export type NamhaeOrderRow = {
  order_no: string; order_status: string; shipping_amount: number | null; shipping_payment_status: string | null;
  updated_at: string; ordered_on?: string | null; purchase_skipped?: boolean | null;
};
export type NamhaeItemRow = {
  order_no: string; pro_no: string; product_code: string; product_name: string; product_status: string; shop_order_no: string;
  quantity?: number | null; unit_price_cny?: number | string | null; price_from_total?: boolean | null;
  option_text?: string | null; item_url?: string | null; status_changed_at?: string | null;
};
export type ProductLink = { product_code: string; sku: string; memo: string | null };
export type StatusRule = { status_text: string; location: Location | null; kind: string; guessed: boolean; memo: string | null };
export type PurchaseLine = {
  purchase_id: string; line_no: number; order_no: string | null; pro_no: string | null; product_code: string | null;
  quantity_from: string; price_from: string;
};

/** 재고 위치가 앞으로 가는 순서. 국내 창고와 로켓그로스는 같은 마지막 단계. */
const STEP: Partial<Record<Location, number>> = { ordered: 0, china: 1, transit: 2, domestic: 3, growth: 3 };
export const RULE_LOCATIONS = ["ordered", "china", "transit", "domestic", "growth"] as const;

export const itemKey = (item: NamhaeItemRow) =>
  namhaeProductKey({ code: item.product_code, url: item.item_url ?? null, name: item.product_name });

const normStatus = (text: string) => text.replace(/\s+/g, "");

export function ruleFor(status: string, rules: StatusRule[]): StatusRule | undefined {
  const wanted = normStatus(status);
  return wanted ? rules.find((r) => normStatus(r.status_text) === wanted) : undefined;
}

/** 매입으로 만들지 않았고 '만들지 않기'도 누르지 않은 남해운송 주문. */
export function openOrders(orders: NamhaeOrderRow[], purchases: Pick<Purchase, "namhae_order_no">[]) {
  const used = new Set(purchases.map((p) => p.namhae_order_no).filter(Boolean));
  return orders.filter((o) => !o.purchase_skipped && !used.has(o.order_no));
}

/** 남해운송 주문 상품 → 매입 줄 초안. 수량·단가가 없으면 비워 둔다(사용자가 직접 입력). */
export function draftFromItems(items: NamhaeItemRow[]): DraftLine[] {
  return items.slice().sort((a, b) => Number(a.pro_no) - Number(b.pro_no)).map((item) => {
    const price = item.unit_price_cny === null || item.unit_price_cny === undefined ? null : String(Number(item.unit_price_cny));
    return {
      key: itemKey(item), orderNo: item.order_no, proNo: item.pro_no,
      name: item.product_name || item.product_code || `상품 ${item.pro_no}`,
      option: item.option_text ?? null, status: item.product_status || null,
      quantity: item.quantity ?? null, quantityFrom: item.quantity ? "namhae" : null,
      unitCny: price, priceFrom: price === null ? null : item.price_from_total ? "namhae_total" : "namhae",
    };
  });
}

/**
 * 재고 상품과 연결 안 된 남해운송 상품(상품 연결도 없고 매입 줄로 쓰인 적도 없는 것).
 * '매입으로 만들지 않기'를 누른 주문의 상품은 뺀다.
 */
export function unlinkedProducts(orders: NamhaeOrderRow[], items: NamhaeItemRow[], links: ProductLink[], lines: PurchaseLine[]) {
  const skipped = new Set(orders.filter((o) => o.purchase_skipped).map((o) => o.order_no));
  const linked = new Set(links.map((l) => l.product_code));
  const used = new Set(lines.filter((l) => l.pro_no).map((l) => `${l.order_no}/${l.pro_no}`));
  const out = new Map<string, { key: string; name: string; option: string | null; orderNo: string }>();
  for (const item of items) {
    const key = itemKey(item);
    if (!key || skipped.has(item.order_no) || linked.has(key) || used.has(`${item.order_no}/${item.pro_no}`) || out.has(key)) continue;
    out.set(key, { key, name: item.product_name || item.product_code, option: item.option_text ?? null, orderNo: item.order_no });
  }
  return [...out.values()];
}

/** from → to 로 가는 이동 단계(재고 이동 규칙: 주문 완료 → 중국 창고 → 운송 중 → 국내 창고 또는 로켓그로스). 앞으로만. */
export function movePath(from: Location, to: Location): [Location, Location][] {
  const start = STEP[from];
  const end = STEP[to];
  if (start === undefined || end === undefined || start >= end) return [];
  const chain: Location[] = ["ordered", "china", "transit"];
  const hops: [Location, Location][] = [];
  for (let i = start; i < end; i++) hops.push([chain[i], i + 1 < 3 ? chain[i + 1] : to]);
  return hops;
}

export type MoveSuggestion = {
  id: string;
  lotId: string;
  sku: string;
  purchaseId: string;
  purchasedOn: string;
  orderNo: string;
  lineNo: number | null;
  from: Location;
  /** 규칙이 가리키는 위치. 국내 도착이면 choices 에서 고른다 */
  to: Location;
  choices: Location[];
  quantity: number;
  status: string;
  guessed: boolean;
  /** 이 매입 줄을 남해운송 상품과 어떻게 맞췄는지 */
  matchedBy: "purchase_line" | "product_link";
};

export type MoveInput = {
  purchases: Purchase[]; lots: Lot[]; balances: Balance[]; items: NamhaeItemRow[]; links: ProductLink[];
  lines: PurchaseLine[]; rules: StatusRule[]; options: Pick<StockOption, "sku" | "channel">[];
};

/** 남해운송 상태에 맞춰 옮길 재고. 같은 매입 줄에 남해운송 상품이 여럿이면 가장 덜 간 상태를 따른다. */
export function moveSuggestions(input: MoveInput): MoveSuggestion[] {
  const linkSku = new Map(input.links.map((l) => [l.product_code, l.sku]));
  const out: MoveSuggestion[] = [];
  for (const purchase of input.purchases.slice().sort((a, b) => a.purchased_on.localeCompare(b.purchased_on))) {
    if (!purchase.namhae_order_no) continue;
    const orderItems = input.items.filter((i) => i.order_no === purchase.namhae_order_no);
    if (!orderItems.length) continue;
    for (const lot of input.lots.filter((l) => l.purchase_id === purchase.id).sort((a, b) => Number(a.line_no) - Number(b.line_no))) {
      const line = input.lines.find((l) => l.purchase_id === purchase.id && l.line_no === lot.line_no && l.pro_no);
      const matchedBy = line ? "purchase_line" as const : "product_link" as const;
      const matched = line ? orderItems.filter((i) => i.pro_no === line.pro_no)
        : orderItems.filter((i) => linkSku.get(itemKey(i)) === lot.sku);
      let target: { rule: StatusRule; status: string } | null = null;
      for (const item of matched) {
        const rule = ruleFor(item.product_status, input.rules);
        if (!rule?.location) continue;
        if (!target || STEP[rule.location]! < STEP[target.rule.location!]!) target = { rule, status: item.product_status };
      }
      if (!target) continue;
      const to = target.rule.location!;
      const growthOnly = input.options.some((o) => o.sku === lot.sku)
        && input.options.filter((o) => o.sku === lot.sku).every((o) => o.channel === "growth");
      const arrival = STEP[to] === 3;
      const preferred: Location = to === "growth" || (arrival && growthOnly) ? "growth" : to;
      for (const balance of input.balances.filter((b) => b.lot_id === lot.id)) {
        const qty = Number(balance.quantity);
        if (qty <= 0 || !movePath(balance.location, preferred).length) continue;
        out.push({
          id: `${lot.id}/${balance.location}`, lotId: lot.id, sku: lot.sku, purchaseId: purchase.id,
          purchasedOn: purchase.purchased_on, orderNo: purchase.namhae_order_no, lineNo: lot.line_no,
          from: balance.location, to: preferred,
          choices: arrival ? (preferred === "growth" ? ["growth", "domestic"] : ["domestic", "growth"]) : [preferred],
          quantity: qty, status: target.status, guessed: target.rule.guessed, matchedBy,
        });
      }
    }
  }
  return out;
}

/** 규칙이 없는 남해운송 상태(규칙 표에 더하라고 보여 준다). */
export function statusesWithoutRule(orders: NamhaeOrderRow[], items: NamhaeItemRow[], rules: StatusRule[]) {
  const seen = new Set<string>();
  for (const text of [...orders.map((o) => o.order_status), ...items.map((i) => i.product_status)]) {
    const status = text?.trim();
    if (status && !ruleFor(status, rules)) seen.add(status);
  }
  return [...seen].sort();
}

/** 알림 숫자: 매입으로 만들지 않은 주문, 연결 안 된 상품, 옮길 재고. */
export function namhaeAttentionCounts(input: MoveInput & { orders: NamhaeOrderRow[] }) {
  return {
    openOrders: openOrders(input.orders, input.purchases).length,
    unlinkedProducts: unlinkedProducts(input.orders, input.items, input.links, input.lines).length,
    moves: moveSuggestions(input).length,
  };
}
