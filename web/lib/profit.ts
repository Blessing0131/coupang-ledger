/**
 * 월 손익과 상품별 손익(ROADMAP 단계 3). 판매일(매출) 기준이다. 쿠팡 정산·지급 기준 화면(/lab)과 섞지 않는다.
 *
 * 월 손익 영수증(사용자 엑셀의 월 정리 순서):
 *   매출 → (마진 계산 대기 매출은 따로) → 판매수수료 → 물류비·포장비 → 매입원가 → 판매 마진
 *   → 쿠팡 광고비 → 외부 광고비 → 고정지출(항목별) → 순수익
 *
 * - 하루 계산은 margin.ts 의 salesMargin(dailySales 결과)을 그대로 쓴다. 광고비도 그 결과(advertising)에서만 가져온다
 *   (광고 보고서 종류가 바뀌어도 daily-sales.ts 만 고치면 되게).
 * - 판매 마진은 마진을 아는 줄만 더한다. 원가·판매비용을 모르는 줄의 매출은 '마진 계산 대기 매출'로 따로 보여 주고 0원으로 계산하지 않는다.
 *   그래서 판매 마진 = 계산한 매출 − 수수료 − 물류비·포장비 − 매입원가 가 원 단위까지 맞는다.
 * - 고정지출: 비용 입력(expenses) + 매달 나가는 돈(recurring_expenses). 그 달에 같은 항목·같은 이름(메모)의 비용을 직접 넣었으면
 *   매달 항목 대신 직접 넣은 금액을 쓴다.
 * - 광고비 두 번 빼기 방지: 그 달에 광고센터 보고서 광고비가 하루라도 있으면, 비용 입력의 예전 항목 `광고비`(쿠팡 광고비를 손으로 넣던 것)는
 *   빼지 않고 줄을 그어 보여 준다. `외부 광고비`는 항상 뺀다.
 * - 부가세 제외 보기(vat = "ex"): /daily 와 같이 모든 금액을 1.1로 나눈 어림값. 보험료·대출이자처럼 부가세가 없는 금액도 함께 나눈다.
 */
import type { DailyOrderPreviews, OrderChannel, ReportSaleItem } from "./daily-reports";
import { dailySales, salesMonthDays, type SalesDay } from "./daily-sales.ts";
import { salesMargin, vatAmount, type MarginContext, type MarginRow, type MarginSort, type MissingPart, type SalesMargin, type VatView } from "./margin.ts";
import type { Grade } from "./unit-cost";
import { categoryLabel, EXTERNAL_AD_CATEGORY, FIXED_CATEGORIES, LEGACY_AD_CATEGORY } from "./expense-categories.ts";

export * from "./expense-categories.ts";

// ---------- 비용 항목 ----------

export type ExpenseEntry = {
  id: number; expense_date: string; category: string; amount: number; memo: string | null;
  /** '이 달만 다른 금액'으로 넣은 비용이면 대신하는 매달 나가는 돈의 id(이름을 바꿔도 연결 유지) */
  recurring_id?: number | null;
};
export type RecurringItem = {
  id: number; category: string; name: string; amount: number;
  /** YYYY-MM */ start_month: string; /** YYYY-MM, 비어 있으면 계속 */ end_month: string | null;
  /** 매달 며칠(보여 주기만) */ day_of_month: number | null; memo?: string | null;
};

export const sameName = (a: string | null | undefined, b: string | null | undefined) => normalName(a) === normalName(b);
const normalName = (value: string | null | undefined) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

export function recurringActive(item: Pick<RecurringItem, "start_month" | "end_month">, month: string) {
  return item.start_month <= month && (item.end_month === null || item.end_month >= month);
}

/** 두 기간(YYYY-MM, 끝이 없으면 계속)이 겹치는지 */
const overlaps = (a: Pick<RecurringItem, "start_month" | "end_month">, b: Pick<RecurringItem, "start_month" | "end_month">) =>
  (a.end_month === null || a.end_month >= b.start_month) && (b.end_month === null || b.end_month >= a.start_month);

/**
 * 같은 항목·같은 이름의 매달 나가는 돈이 기간이 겹치게 두 개 있으면 '이 달만 다른 금액'이 어느 것을 대신하는지 헷갈리므로 막는다.
 * 겹치는 다른 항목을 돌려준다(없으면 null). id 가 같은 항목(고치는 중인 자신)은 뺀다.
 */
export function recurringConflict(items: RecurringItem[], candidate: Pick<RecurringItem, "category" | "name" | "start_month" | "end_month"> & { id?: number }) {
  return items.find((r) => r.id !== candidate.id && r.category === candidate.category && sameName(r.name, candidate.name)
    && overlaps(r, candidate)) ?? null;
}

export type CostEntry = {
  key: string;
  source: "expense" | "recurring";
  id: number;
  category: string;
  name: string;
  /** 비용 날짜(직접 입력) */
  date: string | null;
  dayOfMonth: number | null;
  amount: number;
  /** counted: 뺌, replaced: 같은 이름 직접 입력이 있어 빼지 않음(매달 항목), ads_data: 광고센터 광고비가 있어 빼지 않음 */
  status: "counted" | "replaced" | "ads_data";
  /** 직접 입력한 비용이 매달 항목을 대신하는지 */
  replacesRecurring: boolean;
};

export type CostLine = { category: string; label: string; amount: number; entries: CostEntry[] };

/** 그 달의 비용 입력과 매달 나가는 돈을 항목별 줄로 만든다. */
export function monthCosts(month: string, expenses: ExpenseEntry[], recurring: RecurringItem[],
  options: { hasAdData: boolean; vat?: VatView }) {
  const vat = options.vat ?? "in";
  const inMonth = expenses.filter((e) => e.expense_date.slice(0, 7) === month);
  const active = recurring.filter((r) => recurringActive(r, month));
  // 직접 넣은 비용 하나는 매달 항목 하나만 대신한다.
  // ① recurring_id 로 연결된 비용(이 달만 다른 금액) ② 연결이 없으면 같은 항목·같은 이름의 아직 대신되지 않은 항목 하나(id 순)
  const replacedBy = new Map<number, number>();
  for (const e of inMonth) {
    if (e.recurring_id == null) continue;
    const target = active.find((r) => r.id === Number(e.recurring_id));
    if (target && !replacedBy.has(target.id)) replacedBy.set(target.id, e.id);
  }
  const linked = new Set(replacedBy.values());
  for (const e of inMonth) {
    if (linked.has(e.id) || e.recurring_id != null) continue;
    const target = [...active].sort((a, b) => a.id - b.id)
      .find((r) => !replacedBy.has(r.id) && r.category === e.category && sameName(e.memo, r.name));
    if (target) replacedBy.set(target.id, e.id);
  }
  const replacing = new Set(replacedBy.values());
  const entries: CostEntry[] = [
    ...inMonth.map((e): CostEntry => ({
      key: `e${e.id}`, source: "expense", id: e.id, category: e.category, name: e.memo?.trim() || categoryLabel(e.category),
      date: e.expense_date, dayOfMonth: null, amount: vatAmount(Number(e.amount), vat),
      status: e.category === LEGACY_AD_CATEGORY && options.hasAdData ? "ads_data" : "counted",
      replacesRecurring: replacing.has(e.id),
    })),
    ...active.map((r): CostEntry => ({
      key: `r${r.id}`, source: "recurring", id: r.id, category: r.category, name: r.name, date: null, dayOfMonth: r.day_of_month,
      amount: vatAmount(Number(r.amount), vat), status: replacedBy.has(r.id) ? "replaced" : "counted", replacesRecurring: false,
    })),
  ];
  const order = (category: string) => {
    const i = (FIXED_CATEGORIES as readonly string[]).indexOf(category);
    return i < 0 ? FIXED_CATEGORIES.length : i;
  };
  const line = (category: string): CostLine => {
    const list = entries.filter((e) => e.category === category)
      .sort((a, b) => Number(a.source === "recurring") - Number(b.source === "recurring") || (a.date ?? "").localeCompare(b.date ?? ""));
    return { category, label: categoryLabel(category), entries: list,
      amount: list.filter((e) => e.status === "counted").reduce((sum, e) => sum + e.amount, 0) };
  };
  const fixedCategories = [...new Set(entries.map((e) => e.category))]
    .filter((c) => c !== EXTERNAL_AD_CATEGORY && c !== LEGACY_AD_CATEGORY)
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b, "ko"));
  return {
    entries,
    externalAds: line(EXTERNAL_AD_CATEGORY),
    legacyAds: line(LEGACY_AD_CATEGORY),
    fixed: fixedCategories.map(line),
  };
}

// ---------- 하루씩 마진 ----------

export type SaleItem = ReportSaleItem & { origin: "wing" | "order" };

export type ProfitDay = {
  date: string;
  /** 그날 매출(부가세 보기 적용). 매출 자료가 없으면 null */
  revenue: number | null;
  waiting: OrderChannel[];
  margin: SalesMargin<SaleItem>;
};

/** 기간 안의 날마다 dailySales → salesMargin. /daily 달력과 같은 계산이다. */
export function profitDays(days: SalesDay[], orders: DailyOrderPreviews, ctx: MarginContext, from: string, to: string): ProfitDay[] {
  return days.filter((day) => day.date >= from && day.date <= to).map((day) => {
    const sales = dailySales(day, orders[day.date]);
    return {
      date: day.date,
      revenue: sales.revenue === null ? null : vatAmount(sales.revenue, ctx.vat ?? "in"),
      waiting: sales.waiting,
      margin: salesMargin(sales, day.date, ctx),
    };
  });
}

/** daily_reports 표가 없으면 /daily 처럼 파일 없는 날짜만 만든다(주문 기준 잠정 매출로 계산됨). */
export function orderOnlyDays(from: string, to: string): SalesDay[] {
  return monthsBetween(from, to).flatMap((month) => salesMonthDays(month, [])).filter((day) => day.date >= from && day.date <= to);
}

// ---------- 월 손익 ----------

export type MonthProfit = {
  month: string;
  vat: VatView;
  /** 계산에 넣은 마지막 날(이번 달은 오늘) */
  through: string | null;
  /** 매출 합계. 매출 자료가 하루도 없으면 null */
  revenue: number | null;
  /** 주문 기준 잠정 매출이 섞였는지(Wing 파일이 없는 날) */
  tentative: boolean;
  tentativeDays: number;
  /** 판매방식 하나가 아직 안 들어온 날 */
  waitingDays: number;
  /** 마진을 계산한 줄의 매출 */
  knownRevenue: number;
  pending: { revenue: number; options: number; noItemDays: number };
  fee: number;
  /** 물류비 + 포장비 */
  logistics: number;
  cost: number;
  /** 판매 마진(마진을 아는 줄만). 계산한 줄이 하나도 없으면 null */
  salesMargin: number | null;
  marginRate: number | null;
  /** 판매 마진이 일부만인지(대기 매출·상품별 파일 없는 날·대기 판매방식) */
  marginPartial: boolean;
  /** 광고센터 보고서 광고비 합계. 자료가 하루도 없으면 null */
  coupangAds: number | null;
  /** 매출은 있는데 광고비 자료가 없는 날 */
  adMissingDays: string[];
  externalAds: CostLine;
  legacyAds: CostLine & { excluded: boolean };
  fixed: CostLine[];
  fixedTotal: number;
  /** 순수익 = 판매 마진 − 쿠팡 광고비 − 외부 광고비 − 고정지출 */
  netProfit: number | null;
  salesDays: number;
};

/**
 * options.today: 오늘(서울). 오늘 광고비는 아직 나오지 않으므로 '광고비 자료 없는 날'에서 뺀다(/daily 알림과 같이 어제까지).
 */
export function monthProfit(month: string, days: ProfitDay[], expenses: ExpenseEntry[], recurring: RecurringItem[],
  vat: VatView = "in", options: { today?: string } = {}): MonthProfit {
  const inMonth = days.filter((d) => d.date.slice(0, 7) === month);
  const sold = inMonth.filter((d) => d.revenue !== null);
  const rows = inMonth.flatMap((d) => d.margin.rows);
  const known = rows.filter((r) => r.margin !== null);
  const pendingRows = rows.filter((r) => r.margin === null);
  const sum = (list: MarginRow<SaleItem>[], pick: (r: MarginRow<SaleItem>) => number) => list.reduce((s, r) => s + pick(r), 0);
  const revenue = sold.length ? sold.reduce((s, d) => s + d.revenue!, 0) : null;
  const knownRevenue = sum(known, (r) => r.revenue);
  const noItemDays = inMonth.filter((d) => d.margin.noItems).length;
  const salesMarginValue = known.length ? sum(known, (r) => r.margin!) : revenue === 0 ? 0 : null;
  const adDays = inMonth.filter((d) => d.margin.advertising !== null);
  const hasAdData = adDays.length > 0;
  const costs = monthCosts(month, expenses, recurring, { hasAdData, vat });
  const legacyCounted = !hasAdData;
  const fixedTotal = costs.fixed.reduce((s, l) => s + l.amount, 0) + (legacyCounted ? costs.legacyAds.amount : 0);
  const coupangAds = hasAdData ? adDays.reduce((s, d) => s + d.margin.advertising!, 0) : null;
  const waitingDays = sold.filter((d) => d.waiting.length > 0).length;
  const tentativeDays = sold.filter((d) => d.margin.tentative).length;
  return {
    month, vat,
    through: inMonth.length ? inMonth[inMonth.length - 1].date : null,
    revenue, tentative: tentativeDays > 0, tentativeDays, waitingDays,
    knownRevenue,
    pending: { revenue: revenue === null ? 0 : revenue - knownRevenue,
      options: new Set(pendingRows.map((r) => r.vendorItemId)).size, noItemDays },
    fee: sum(known, (r) => r.fee!),
    logistics: sum(known, (r) => r.logistics! + r.packing),
    cost: sum(known, (r) => r.cost!),
    salesMargin: salesMarginValue,
    marginRate: salesMarginValue === null || knownRevenue <= 0 ? null : salesMarginValue / knownRevenue,
    marginPartial: pendingRows.length > 0 || noItemDays > 0 || waitingDays > 0,
    coupangAds,
    adMissingDays: sold.filter((d) => d.margin.advertising === null && (!options.today || d.date < options.today)).map((d) => d.date),
    externalAds: costs.externalAds,
    legacyAds: { ...costs.legacyAds, excluded: !legacyCounted && costs.legacyAds.entries.length > 0 },
    fixed: costs.fixed,
    fixedTotal,
    netProfit: salesMarginValue === null ? null : salesMarginValue - (coupangAds ?? 0) - costs.externalAds.amount - fixedTotal,
    salesDays: sold.length,
  };
}

/** 매출도 광고비도 비용도 하나도 없는 달(지난달 비교에서 '—'로) */
export function hasMonthData(p: MonthProfit) {
  return p.revenue !== null || p.coupangAds !== null || p.externalAds.entries.length > 0 || p.fixed.length > 0
    || p.legacyAds.entries.length > 0;
}

/** 지난달 대비 차이. 둘 중 하나를 모르면 null */
export const change = (current: number | null, previous: number | null | undefined) =>
  current === null || previous === null || previous === undefined ? null : current - previous;

// ---------- 상품별 손익 ----------

export type OptionProfit = {
  key: string;
  vendorItemId: string;
  channel: OrderChannel | null;
  name: string;
  productName: string | null;
  sku: string | null;
  grade: Grade | null;
  resale: boolean;
  quantity: number;
  /** 매출 합계(대기 줄 포함) */
  revenue: number;
  /** 아래 금액은 마진을 아는 줄만 */
  fee: number;
  logistics: number;
  cost: number;
  margin: number | null;
  knownRevenue: number;
  marginRate: number | null;
  /** 원가·판매비용을 몰라 마진에서 뺀 매출 */
  pendingRevenue: number;
  missing: MissingPart[];
  /** 주문 기준 잠정 줄이 섞였는지 */
  tentative: boolean;
  warning: ProfitWarning;
  /** 단계 5(상품별 광고)에서 채운다: 상품에 붙은 광고비와 광고 수익률(광고 전환매출 ÷ 광고비) */
  advertising: number | null;
  adReturn: number | null;
};

export type ProfitWarning = "loss" | "low" | null;
/** 마진율이 이보다 낮으면 '저마진' 경고 */
export const LOW_MARGIN_RATE = 0.1;

export type ProductProfit = Omit<OptionProfit, "vendorItemId" | "channel" | "productName" | "grade" | "resale" | "missing"> & {
  options: OptionProfit[];
  pendingCount: number;
};

const warningOf = (margin: number | null, rate: number | null): ProfitWarning =>
  margin !== null && margin < 0 ? "loss" : rate !== null && rate < LOW_MARGIN_RATE ? "low" : null;
const rateOf = (margin: number | null, revenue: number) => (margin === null || revenue <= 0 ? null : margin / revenue);

function byMargin(a: { margin: number | null; revenue: number }, b: { margin: number | null; revenue: number }) {
  if (a.margin === null || b.margin === null) return Number(a.margin === null) - Number(b.margin === null) || b.revenue - a.revenue;
  return a.margin - b.margin || b.revenue - a.revenue;
}
const byRevenue = (a: { revenue: number }, b: { revenue: number }) => b.revenue - a.revenue;

type Totals = Pick<OptionProfit, "quantity" | "revenue" | "fee" | "logistics" | "cost" | "margin" | "knownRevenue" | "pendingRevenue" | "tentative">;

function addUp(list: Totals[]): Totals {
  const known = list.filter((o) => o.margin !== null);
  return {
    quantity: list.reduce((s, o) => s + o.quantity, 0),
    revenue: list.reduce((s, o) => s + o.revenue, 0),
    fee: list.reduce((s, o) => s + o.fee, 0),
    logistics: list.reduce((s, o) => s + o.logistics, 0),
    cost: list.reduce((s, o) => s + o.cost, 0),
    margin: known.length ? known.reduce((s, o) => s + o.margin!, 0) : null,
    knownRevenue: list.reduce((s, o) => s + o.knownRevenue, 0),
    pendingRevenue: list.reduce((s, o) => s + o.pendingRevenue, 0),
    tentative: list.some((o) => o.tentative),
  };
}

/**
 * 기간 안의 상품별 손익: 옵션(같은 판매방식)마다 여러 날을 더하고, 같은 재고 상품(SKU)의 등급 옵션은 한 상품 아래로,
 * 연결 안 된 옵션은 상품명으로 묶는다(margin.ts groupByProduct 와 같은 규칙).
 * 판 것이 없는 줄(수량 0·매출 0)은 뺀다. 마진은 아는 줄만 더하고, 모르는 줄의 매출은 pendingRevenue.
 */
export function productProfit(days: ProfitDay[], sort: MarginSort = "revenue"): ProductProfit[] {
  const options = new Map<string, { rows: MarginRow<SaleItem>[]; last: string }>();
  for (const day of days) {
    for (const row of day.margin.rows) {
      if (row.quantity === 0 && row.amount === 0) continue;
      const key = `${row.vendorItemId}|${row.channel ?? ""}`;
      const entry = options.get(key) ?? { rows: [], last: day.date };
      entry.rows.push(row);
      entry.last = day.date;
      options.set(key, entry);
    }
  }
  const compare = sort === "margin" ? byMargin : byRevenue;
  const list: OptionProfit[] = [...options.entries()].map(([key, { rows }]) => {
    const known = rows.filter((r) => r.margin !== null);
    const pending = rows.filter((r) => r.margin === null);
    const latest = rows[rows.length - 1];
    const named = [...rows].reverse().find((r) => r.origin === "wing") ?? latest;
    const margin = known.length ? known.reduce((s, r) => s + r.margin!, 0) : null;
    const knownRevenue = known.reduce((s, r) => s + r.revenue, 0);
    const marginRate = rateOf(margin, knownRevenue);
    return {
      key, vendorItemId: latest.vendorItemId, channel: latest.channel ?? null,
      name: (named.name || latest.name || "").trim(), productName: rows.map((r) => r.productName).findLast(Boolean)?.trim() || null,
      sku: rows.map((r) => r.breakdown.sku).findLast(Boolean) ?? null,
      grade: latest.grade, resale: rows.some((r) => r.resale),
      quantity: rows.reduce((s, r) => s + r.quantity, 0),
      revenue: rows.reduce((s, r) => s + r.revenue, 0),
      fee: known.reduce((s, r) => s + r.fee!, 0),
      logistics: known.reduce((s, r) => s + r.logistics! + r.packing, 0),
      cost: known.reduce((s, r) => s + r.cost!, 0),
      margin, knownRevenue, marginRate,
      pendingRevenue: pending.reduce((s, r) => s + r.revenue, 0),
      missing: [...new Set(pending.flatMap((r) => r.missing))],
      tentative: rows.some((r) => r.origin === "order"),
      warning: warningOf(margin, marginRate),
      advertising: null, adReturn: null,
    };
  });
  const groups = new Map<string, OptionProfit[]>();
  for (const option of list) {
    const label = (option.productName || option.name).trim();
    const key = option.sku ? `sku:${option.sku}` : label ? `name:${label}` : `option:${option.vendorItemId}`;
    groups.set(key, [...(groups.get(key) ?? []), option]);
  }
  return [...groups.entries()].map(([key, opts]): ProductProfit => {
    const totals = addUp(opts);
    const main = opts.find((o) => !o.resale && (o.grade ?? "new") === "new" && o.productName)
      ?? opts.find((o) => o.productName) ?? opts.find((o) => !o.resale) ?? opts[0];
    const marginRate = rateOf(totals.margin, totals.knownRevenue);
    return {
      key, name: (main.productName || main.name).trim() || "상품명 자료 없음", sku: opts[0].sku,
      ...totals, marginRate, warning: warningOf(totals.margin, marginRate),
      options: [...opts].sort(compare),
      pendingCount: opts.filter((o) => o.pendingRevenue !== 0 || o.margin === null).length,
      advertising: null, adReturn: null,
    };
  }).sort(compare);
}

export type UnitemizedSales = {
  /** 매출은 있는데 상품별 내역이 없는 날(요약 파일 등)의 매출 합계 — 상품별 손익에 들어가지 않는다 */
  revenue: number;
  noItemDays: number;
  /** 판매방식 하나의 자료가 아직 없는 날(그 판매방식 매출이 빠짐) */
  waitingDays: number;
};

/** 상품별 손익에 들어가지 못한 매출. 있으면 상품별 합계는 '일부'다. */
export function unitemizedSales(days: ProfitDay[]): UnitemizedSales {
  const noItems = days.filter((d) => d.margin.noItems && d.revenue !== null);
  return {
    revenue: noItems.reduce((s, d) => s + d.revenue!, 0),
    noItemDays: noItems.length,
    waitingDays: days.filter((d) => d.revenue !== null && d.waiting.length > 0).length,
  };
}

/** 상품별 손익 전체 합계 */
export function productTotals(products: ProductProfit[]) {
  const totals = addUp(products);
  return { ...totals, marginRate: rateOf(totals.margin, totals.knownRevenue) };
}

// ---------- 기간 ----------

export type PeriodKey = "this-month" | "last-month" | "7d" | "30d" | "custom";
export const PERIOD_NAMES: Record<PeriodKey, string> = {
  "this-month": "이번 달", "last-month": "지난달", "7d": "최근 7일", "30d": "최근 30일", custom: "직접 기간",
};
/** 직접 기간으로 고를 수 있는 가장 긴 날 수 */
export const MAX_PERIOD_DAYS = 186;

export function addDays(day: string, delta: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);
}
export function monthEnd(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export function previousMonth(month: string) {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
/** from ~ to 사이의 달(YYYY-MM) */
export function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  for (let month = from.slice(0, 7); month <= to.slice(0, 7);) {
    out.push(month);
    const [y, m] = month.split("-").map(Number);
    month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return out;
}

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().startsWith(value);

/** ?period=&from=&to= → 기간. 오늘 이후는 오늘까지로 자르고, 잘못된 값은 이번 달. */
export function pickPeriod(params: { period?: unknown; from?: unknown; to?: unknown }, today: string) {
  const key = (Object.keys(PERIOD_NAMES) as PeriodKey[]).find((k) => k === params.period) ?? "this-month";
  const thisMonth = today.slice(0, 7);
  if (key === "last-month") {
    const month = previousMonth(thisMonth);
    return { key, from: `${month}-01`, to: monthEnd(month), note: null };
  }
  if (key === "7d") return { key, from: addDays(today, -6), to: today, note: null };
  if (key === "30d") return { key, from: addDays(today, -29), to: today, note: null };
  if (key === "custom" && isDay(params.from) && isDay(params.to)) {
    let from = params.from <= params.to ? params.from : params.to;
    let to = params.from <= params.to ? params.to : params.from;
    let note: string | null = null;
    if (to > today) to = today;
    if (from > to) from = to;
    if (addDays(from, MAX_PERIOD_DAYS - 1) < to) {
      from = addDays(to, -(MAX_PERIOD_DAYS - 1));
      note = `기간은 ${MAX_PERIOD_DAYS}일까지 볼 수 있어 ${from}부터로 줄였어요.`;
    }
    return { key, from, to, note };
  }
  return { key: "this-month" as PeriodKey, from: `${thisMonth}-01`, to: today, note: null };
}
