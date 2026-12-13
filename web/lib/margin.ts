/**
 * 상품별 판매 마진(ROADMAP 단계 2).
 *
 * 마진 = 매출 − 판매비용(수수료 + 물류비 + 포장비) − 매입원가(개당 원가 × 수량). 광고비는 빼지 않는다(그날 합계에서만 뺀다, D3).
 *
 * - 금액은 모두 부가세 포함(D1). 수수료·물류비의 부가세 처리는 selling-costs.ts 의 sellingCostWon 을 따른다
 *   (쿠팡 수수료율은 부가세 별도라 ×1.1, '부가세 별도'로 넣은 물류비도 ×1.1). 매입원가는 수입 때 낸 금액 그대로.
 * - 수수료율·물류비·원가 중 하나라도 모르면 0원으로 계산하지 않는다. 그 줄은 margin = null(마진 계산 대기)이고
 *   그날 합계에서 빠지며 pendingCount 로 센다. 합계는 '일부'로 표시한다.
 * - 반품·취소로 수량·매출이 음수인 줄은 같은 식으로 계산한다(수수료·물류비·원가도 음수 = 되돌려 받은 것으로 봄).
 *   실제로는 반품 물류비가 따로 들 수 있어 어림값이다.
 * - 부가세 제외 보기(vat = "ex", 화면 ?vat=ex): 매출·수수료·물류비·포장비·원가·광고비를 모두 1.1로 나눠 원 단위로 반올림한다.
 *   마진은 나눈 금액끼리 다시 빼서 맞춘다. 원가처럼 부가세가 없는 금액도 나누므로 어림값이다.
 *
 * 이 파일은 타입 말고는 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 * 그날 적용 판매비용·개당 원가를 찾는 함수는 MarginContext 로 받는다(margin-context.ts 가 selling-costs.ts·unit-cost.ts 로 만든다).
 */
import type { OrderChannel, ReportSaleItem } from "./daily-reports";
import type { SellingCost } from "./selling-costs";
import type { Grade, UnitCost } from "./unit-cost";

export type VatView = "in" | "ex";
export type MissingPart = "fee" | "logistics" | "cost";
export type CostWon = { fee: number | null; logistics: number | null; packing: number; total: number | null };

export type MarginContext = {
  /** 그날 적용 판매비용(selling-costs.ts sellingCostOn) */
  sellingCost: (vendorItemId: string, day: string) => SellingCost;
  /** 매출·수량에 대한 판매비용 금액(selling-costs.ts sellingCostWon) */
  sellingCostWon: (revenue: number, quantity: number, cost: SellingCost) => CostWon;
  /** 그날 적용 개당 원가(unit-cost.ts unitCostOn) */
  unitCost: (vendorItemId: string, day: string) => UnitCost;
  /** 재고 상품 연결 등급(반품 재판매 최상·상·중·하). 모르면 null */
  grade?: (vendorItemId: string) => Grade | null;
  /**
   * 반품 재판매 옵션처럼 Wing 파일에 상품명 대신 8자리 코드만 있을 때 보여 줄 이름을 찾는다(resolveItemName).
   * 상품 목록(products)의 이름, 재고 상품 이름 순. 모르면 null.
   */
  names?: NameLookup;
  vat?: VatView;
};

/** 이름 찾기 자료(margin-context.ts 가 products·stock_products 로 만든다) */
export type NameLookup = {
  /** 상품 목록(products 표)의 옵션 이름 */
  product: (vendorItemId: string) => string | null;
  /** 재고 상품(SKU) 이름 */
  stock: (sku: string) => string | null;
};

export type MarginInput = Pick<ReportSaleItem, "vendorItemId" | "amount" | "quantity">;

export type MarginBreakdown = {
  quantity: number;
  /** 수수료율(%, 부가세 별도). 금액은 매출 × 율 × 1.1 */
  feePct: number | null;
  /** 개당 물류비(입력한 값). logisticsVatAdded 면 금액에 ×1.1 */
  logisticsPerUnit: number | null;
  logisticsVatAdded: boolean;
  packingPerUnit: number;
  /** 개당 원가(원). 부가세 제외 보기에서는 ÷1.1 */
  unitCost: number | null;
  costFrom: string | null;
  sku: string | null;
  ruleFrom: string | null;
  vat: VatView;
};

export type ItemMargin = {
  revenue: number;
  fee: number | null;
  logistics: number | null;
  packing: number;
  /** 개당 원가(원) */
  unitCost: number | null;
  /** 매입원가 = 개당 원가 × 수량(원 단위 반올림) */
  cost: number | null;
  margin: number | null;
  /** 마진 ÷ 매출. 매출이 0 이하이면 null */
  marginRate: number | null;
  missing: MissingPart[];
  /** 원가가 없을 때 무엇을 기다리는지: purchase = 재고 상품에 연결됐지만 매입 원가 확정 전(/purchases), input = 원가 입력 필요(/costs) */
  costWaiting: "purchase" | "input" | null;
  costSource: UnitCost["source"];
  feeSource: SellingCost["feeSource"];
  breakdown: MarginBreakdown;
};

const VAT = 1.1;

/** 부가세 제외 보기면 ÷1.1 후 원 단위 반올림 */
export function vatAmount(value: number, vat: VatView = "in") {
  return vat === "ex" ? Math.round(value / VAT) : value;
}

export function vatView(value: unknown): VatView {
  return value === "ex" ? "ex" : "in";
}

const sub = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
const rate = (margin: number | null, revenue: number) => (margin === null || revenue <= 0 ? null : margin / revenue);

export function itemMargin(item: MarginInput, day: string, ctx: MarginContext): ItemMargin {
  const vat = ctx.vat ?? "in";
  const quantity = Number(item.quantity);
  const revenueIn = Number(item.amount);
  const selling = ctx.sellingCost(item.vendorItemId, day);
  const unit = ctx.unitCost(item.vendorItemId, day);
  const won = ctx.sellingCostWon(revenueIn, quantity, selling);
  // 판 것이 없는 줄(매출 0원·수량 0개)은 비용도 0원이라 확실히 0원이다.
  const nothingSold = quantity === 0 && revenueIn === 0;
  const fee = nothingSold ? 0 : won.fee;
  const logistics = nothingSold ? 0 : won.logistics;
  const unitCost = unit.won === null ? null : Number(unit.won);
  const costIn = nothingSold ? 0 : unitCost === null ? null : Math.round(unitCost * quantity);
  const missing: MissingPart[] = [];
  if (fee === null) missing.push("fee");
  if (logistics === null) missing.push("logistics");
  if (costIn === null) missing.push("cost");

  const scale = (value: number | null) => (value === null ? null : vatAmount(value, vat));
  const revenue = vatAmount(revenueIn, vat);
  const feeV = scale(fee);
  const logisticsV = scale(logistics);
  const packing = vatAmount(won.packing, vat);
  const cost = scale(costIn);
  const margin = missing.length ? null : revenue - feeV! - logisticsV! - packing - cost!;
  const per = (value: number | null) => (value === null ? null : vat === "ex" ? value / VAT : value);
  return {
    revenue, fee: feeV, logistics: logisticsV, packing, unitCost: per(unitCost), cost,
    margin, marginRate: rate(margin, revenue), missing,
    costWaiting: costIn !== null ? null : unit.sku ? "purchase" : "input",
    costSource: unit.source, feeSource: selling.feeSource,
    breakdown: {
      quantity, feePct: selling.feePct, logisticsPerUnit: per(selling.logisticsWon),
      logisticsVatAdded: selling.vatExcluded, packingPerUnit: per(selling.packingWon)!,
      unitCost: per(unitCost), costFrom: unit.effectiveFrom, sku: unit.sku, ruleFrom: selling.ruleFrom, vat,
    },
  };
}

export type MarginRow<T extends MarginInput = MarginInput> = T & ItemMargin & {
  /** 원래(부가세 포함) 매출. 묶기·정렬에는 쓰지 않는다 */
  amount: number;
  grade: Grade | null;
  /** 반품 재판매 옵션: 등급이 새상품이 아니거나, 옵션명이 8자리 숫자(로켓그로스 반품 재판매로 보임) */
  resale: boolean;
};

export type DayMargin<T extends MarginInput = MarginInput> = {
  rows: MarginRow<T>[];
  revenue: number;
  /** 마진을 아는 줄의 마진 합계. 아는 줄이 하나도 없으면 null(판 것이 없으면 0) */
  margin: number | null;
  /** 마진을 아는 줄의 매출 합계(마진율 계산용) */
  knownRevenue: number;
  marginRate: number | null;
  pendingCount: number;
  pendingRevenue: number;
};

const CODE_NAME = /^\d{8}$/;

export function isResaleOption(item: { name?: string; productName?: string }) {
  return CODE_NAME.test(String(item.name ?? "").trim());
}

/** 화면·엑셀에 보여 줄 이름: '상품명, 옵션명'·'상품명,옵션명'을 '상품명 · 옵션명' 한 모양으로 */
export function displayName(name: string | null | undefined) {
  return String(name ?? "").replace(/\s*,\s*(?=\D|$)/g, " · ").replace(/\s+/g, " ").trim();
}

/**
 * 반품 재판매 옵션은 Wing 파일에 이름 대신 8자리 코드(예: 73088210)만 있다. 보여 줄 이름을 이 순서로 찾는다.
 * ① 상품 목록(products)의 그 옵션 이름 ② 재고 상품 이름 + " (반품 재판매)" ③ 같은 재고 상품의 새상품 옵션 이름 + " (반품 재판매)"
 * ④ 모르면 코드 그대로. 코드가 아닌 이름은 그대로 둔다. 같은 재고 상품의 새상품 이름은 siblings 에서 찾는다.
 */
export function resolveItemName(item: { vendorItemId: string; name?: string; productName?: string }, sku: string | null,
  names: NameLookup | undefined, siblings: { name?: string; productName?: string; sku: string | null }[] = []): string {
  const name = String(item.name ?? "").trim();
  if (!CODE_NAME.test(name) || item.productName?.trim()) return name;
  const listed = names?.product(item.vendorItemId)?.trim();
  if (listed && !CODE_NAME.test(listed)) return listed;
  const stock = sku ? names?.stock(sku)?.trim() : null;
  if (stock) return `${stock} (반품 재판매)`;
  const sibling = sku ? siblings.find((s) => s.sku === sku && !CODE_NAME.test(String(s.name ?? "").trim()) && (s.productName || s.name)) : undefined;
  if (sibling) return `${(sibling.productName || sibling.name)!.trim()} (반품 재판매)`;
  return name;
}

export function dayMargin<T extends MarginInput>(items: T[], day: string, ctx: MarginContext): DayMargin<T> {
  const base = items.map((item) => ({
    ...item, ...itemMargin(item, day, ctx), amount: item.amount,
    grade: ctx.grade?.(item.vendorItemId) ?? null,
    resale: isResaleOption(item as { name?: string }) || Boolean(ctx.grade?.(item.vendorItemId) && ctx.grade(item.vendorItemId) !== "new"),
  }));
  // 8자리 코드 이름(반품 재판매)은 아는 이름으로 바꾼다. 반품 재판매 표시(resale)는 위에서 코드로 이미 정했다.
  const siblings = base.map((row) => ({ ...(row as { name?: string; productName?: string }), sku: row.breakdown.sku }));
  const rows = base.map((row) => {
    const named = row as typeof row & { name?: string; productName?: string };
    if (!isResaleOption(named)) return row;
    const name = resolveItemName(named, row.breakdown.sku, ctx.names, siblings);
    return name === named.name ? row : { ...row, name };
  });
  const known = rows.filter((row) => row.margin !== null);
  const pending = rows.filter((row) => row.margin === null);
  const margin = known.length ? known.reduce((sum, row) => sum + row.margin!, 0) : rows.length ? null : 0;
  const knownRevenue = known.reduce((sum, row) => sum + row.revenue, 0);
  return {
    rows, revenue: rows.reduce((sum, row) => sum + row.revenue, 0),
    margin, knownRevenue, marginRate: rate(margin, knownRevenue),
    pendingCount: pending.length,
    pendingRevenue: pending.reduce((sum, row) => sum + row.revenue, 0),
  };
}

/** dailySales()(daily-sales.ts) 결과 중 마진 계산에 쓰는 부분 */
export type SalesForMargin<T extends MarginInput = MarginInput> = {
  revenue: number | null;
  advertising: number | null;
  tentative: boolean;
  waiting: OrderChannel[];
  items: T[];
};

export type SalesMargin<T extends MarginInput = MarginInput> = DayMargin<T> & {
  /** 판매 마진. 모르면 null */
  margin: number | null;
  advertising: number | null;
  /** 판매 마진 − 광고비. 둘 다 있을 때만 */
  afterAdvertising: number | null;
  /** 마진 계산 대기 줄이 있거나 아직 안 들어온 판매방식이 있어 합계가 일부만인지 */
  partial: boolean;
  tentative: boolean;
  /** 매출은 있는데 상품별 내역이 없어(요약 파일 등) 마진을 못 구한 날 */
  noItems: boolean;
};

/** 하루 매출 자료(dailySales 결과)에 상품별 마진과 그날 합계를 붙인다. */
export function salesMargin<T extends MarginInput>(sales: SalesForMargin<T>, day: string, ctx: MarginContext): SalesMargin<T> {
  const vat = ctx.vat ?? "in";
  const base = dayMargin(sales.items, day, ctx);
  const noItems = sales.revenue !== null && sales.revenue !== 0 && sales.items.length === 0;
  const margin = sales.revenue === null || noItems ? null : base.margin;
  const advertising = sales.advertising === null ? null : vatAmount(sales.advertising, vat);
  return {
    ...base, margin, advertising,
    afterAdvertising: margin === null || advertising === null ? null : margin - advertising,
    partial: margin !== null && (base.pendingCount > 0 || sales.waiting.length > 0),
    tentative: sales.tentative,
    noItems,
  };
}

export type PeriodAmount = { amount: number | null; partial: boolean; tentative: boolean };

/**
 * 여러 날(주차·월) 합계. 마진을 아는 날만 더하고, 모르는 날이나 일부인 날이 있으면 partial. 매출이 없는 날은 건너뛴다.
 * 광고비 뺀 마진이 일부인 까닭: pendingDays = 대기 상품·대기 판매방식이 빠진 날(실제보다 낮게 보임),
 * noAdsDays = 마진은 있는데 광고비 자료가 없어 뺀 날.
 */
export function marginPeriod(days: { margin: number | null; afterAdvertising: number | null; partial: boolean; tentative: boolean;
  hasSales: boolean; advertising: number | null }[]) {
  const total = (key: "margin" | "afterAdvertising"): PeriodAmount => {
    const relevant = days.filter((d) => d.hasSales || (key === "afterAdvertising" && d.advertising !== null));
    const known = relevant.filter((d) => d[key] !== null);
    return {
      amount: known.length ? known.reduce((sum, d) => sum + d[key]!, 0) : null,
      partial: known.length < relevant.length || known.some((d) => d.partial),
      tentative: known.some((d) => d.tentative),
    };
  };
  return {
    margin: total("margin"), afterAdvertising: total("afterAdvertising"),
    pendingDays: days.filter((d) => d.margin !== null && d.partial).length,
    noAdsDays: days.filter((d) => d.hasSales && d.margin !== null && d.advertising === null).length,
  };
}

export type ProductGroup<T extends MarginInput> = {
  key: string;
  name: string;
  sku: string | null;
  rows: MarginRow<T>[];
  quantity: number;
  revenue: number;
  margin: number | null;
  /** 마진을 아는 옵션만의 마진율(partial 이면 '계산된 상품 기준') */
  marginRate: number | null;
  pendingCount: number;
  /** 대기 옵션이 있어 마진이 일부만인지 */
  partial: boolean;
};

export type MarginSort = "margin" | "revenue";

function byMargin(a: { margin: number | null; revenue: number }, b: { margin: number | null; revenue: number }) {
  if (a.margin === null || b.margin === null) return Number(a.margin === null) - Number(b.margin === null) || b.revenue - a.revenue;
  return a.margin - b.margin || b.revenue - a.revenue;
}
const byRevenue = (a: { revenue: number }, b: { revenue: number }) => b.revenue - a.revenue;

/**
 * 같은 재고 상품(SKU)에 연결된 옵션(새상품·반품 재판매 등급)은 한 상품 아래로, 연결 안 된 옵션은 상품명으로 묶는다.
 * sort: margin = 마진 낮은 순(대기 줄은 뒤), revenue = 매출 높은 순.
 */
export function groupByProduct<T extends MarginInput & { name?: string; productName?: string }>(
  rows: MarginRow<T>[], sort: MarginSort = "margin",
): ProductGroup<T>[] {
  const groups = new Map<string, MarginRow<T>[]>();
  for (const row of rows) {
    const sku = row.breakdown.sku;
    const label = (row.productName || row.name || "").trim();
    const key = sku ? `sku:${sku}` : label ? `name:${label}` : `option:${row.vendorItemId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const compare = sort === "revenue" ? byRevenue : byMargin;
  return [...groups.entries()].map(([key, list]) => {
    const known = list.filter((row) => row.margin !== null);
    const margin = known.length ? known.reduce((sum, row) => sum + row.margin!, 0) : null;
    const knownRevenue = known.reduce((sum, row) => sum + row.revenue, 0);
    // 묶음 이름: 반품 재판매가 아닌 새상품 옵션 → 매출 큰 옵션 순으로 고른다(주문 기준 줄은 상품명이 name 에 있다).
    const main = [...list].sort((a, b) => Number(a.resale) - Number(b.resale)
      || Number((a.grade ?? "new") !== "new") - Number((b.grade ?? "new") !== "new") || b.revenue - a.revenue)[0];
    const pendingCount = list.filter((row) => row.margin === null).length;
    return {
      key, name: (main.productName || main.name || "").trim() || "상품명 자료 없음", sku: list[0].breakdown.sku,
      rows: [...list].sort(compare),
      quantity: list.reduce((sum, row) => sum + row.quantity, 0),
      revenue: list.reduce((sum, row) => sum + row.revenue, 0),
      margin, marginRate: rate(margin, knownRevenue),
      pendingCount, partial: pendingCount > 0,
    };
  }).sort(compare);
}
