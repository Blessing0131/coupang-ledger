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
 * - 상품별 광고(단계 5): 하루 광고비를 ad-allocation.ts 로 광고집행 옵션별·미배분으로 나눠 보여 준다.
 *   순수익은 여전히 그날 합계(쿠팡 광고비)로만 뺀다. 옵션별 '광고 후 마진'은 보여 주기용이라 순수익 계산에 다시 쓰지 않는다.
 */
import { adReturn, breakEvenAdReturn, conversionPartial, dayAds, mergeAdOptions, periodAds,
  type AdOption, type AdWindow, type DayAds, type PeriodAds } from "./ad-allocation.ts";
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
  /**
   * counted: 뺌, replaced: 같은 이름 직접 입력이 있어 빼지 않음(매달 항목), ads_data: 광고센터 광고비가 있어 빼지 않음,
   * upcoming: 이번 달인데 아직 날짜가 안 와서 지금 순수익에서는 빼지 않음(월말 예상 순수익에서만 뺌)
   */
  status: "counted" | "replaced" | "ads_data" | "upcoming";
  /** 직접 입력한 비용이 매달 항목을 대신하는지 */
  replacesRecurring: boolean;
  /** 매달 항목을 이 달에 대신한 직접 입력 비용(이 달만 다른 금액). 매달 항목에만 */
  replacement?: { id: number; amount: number; date: string } | null;
  /** 이번 달 몇 일에 나가는지(직접 입력은 날짜의 일, 매달 항목은 매달 며칠). 아직 안 나간 비용 안내용 */
  dueDay?: number | null;
};

export type CostLine = { category: string; label: string; amount: number; entries: CostEntry[] };

/** 그 달의 비용 입력과 매달 나가는 돈을 항목별 줄로 만든다. */
/**
 * options.today: 오늘(서울). 이번 달이면 아직 날짜가 안 온 비용(매달 며칠이 오늘보다 뒤인 매달 항목, 날짜가 오늘보다 뒤인 직접 입력)은
 * 'upcoming'으로 두고 지금 금액(amount)에서 빼지 않는다. 매달 며칠이 없는 매달 항목은 나간 것으로 본다. 지난달은 모두 나간 것.
 */
export function monthCosts(month: string, expenses: ExpenseEntry[], recurring: RecurringItem[],
  options: { hasAdData: boolean; vat?: VatView; today?: string }) {
  const vat = options.vat ?? "in";
  const current = Boolean(options.today && options.today.slice(0, 7) === month);
  const todayNumber = current ? Number(options.today!.slice(8, 10)) : 99;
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
  const byId = new Map(inMonth.map((e) => [e.id, e]));
  const entries: CostEntry[] = [
    ...inMonth.map((e): CostEntry => {
      const dueDay = Number(e.expense_date.slice(8, 10));
      return {
        key: `e${e.id}`, source: "expense", id: e.id, category: e.category, name: e.memo?.trim() || categoryLabel(e.category),
        date: e.expense_date, dayOfMonth: null, amount: vatAmount(Number(e.amount), vat),
        status: e.category === LEGACY_AD_CATEGORY && options.hasAdData ? "ads_data"
          : dueDay > todayNumber && Number(e.amount) !== 0 ? "upcoming" : "counted", // 0원(이 달은 안 나감)은 기다릴 것이 없다
        replacesRecurring: replacing.has(e.id), dueDay,
      };
    }),
    ...active.map((r): CostEntry => {
      const replacedWith = replacedBy.has(r.id) ? byId.get(replacedBy.get(r.id)!) : undefined;
      return {
        key: `r${r.id}`, source: "recurring", id: r.id, category: r.category, name: r.name, date: null, dayOfMonth: r.day_of_month,
        amount: vatAmount(Number(r.amount), vat),
        status: replacedWith ? "replaced" : r.day_of_month !== null && r.day_of_month > todayNumber ? "upcoming" : "counted",
        replacesRecurring: false, dueDay: r.day_of_month,
        replacement: replacedWith ? { id: replacedWith.id, amount: vatAmount(Number(replacedWith.amount), vat), date: replacedWith.expense_date } : null,
      };
    }),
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
  const upcoming = entries.filter((e) => e.status === "upcoming")
    .sort((a, b) => (a.dueDay ?? 0) - (b.dueDay ?? 0) || a.name.localeCompare(b.name, "ko"));
  return {
    entries,
    /** 이번 달인데 아직 날짜가 안 와 지금 금액에서 뺀 비용(날짜 순) */
    upcoming,
    upcomingTotal: upcoming.reduce((sum, e) => sum + e.amount, 0),
    externalAds: line(EXTERNAL_AD_CATEGORY),
    legacyAds: line(LEGACY_AD_CATEGORY),
    fixed: fixedCategories.map(line),
  };
}

// ---------- 비용 입력 확인 ----------

export const EXPENSE_MEMO_MAX = 200;
/** 비용 한 건의 최대 금액(100억 원). 잘못 붙여 넣은 숫자를 막는다 */
export const EXPENSE_AMOUNT_MAX = 10_000_000_000;

/** 달력에 있는 날짜인지(2026-02-31 같은 날은 아님) */
export function realDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value && value >= "2000-01-01" && value <= "2099-12-31";
}

/** 비용 입력(addExpense) 값 확인. 항목은 정해진 목록만, 날짜는 실제 있는 날, 금액은 1원~100억 원, 메모는 200자까지 */
export function checkExpenseInput(input: { date: string; amount: string; category: string; memo: string }, categories: readonly string[]):
  { ok: true; value: { date: string; amount: number; category: string; memo: string | null } } | { ok: false; message: string } {
  const date = input.date.trim();
  const amountText = input.amount.replace(/[,\s원]/g, "");
  const category = input.category.trim();
  const memo = input.memo.replace(/\s+/g, " ").trim();
  if (!date) return { ok: false, message: "날짜를 고르세요." };
  if (!realDate(date)) return { ok: false, message: "날짜가 달력에 없는 날이에요. 다시 골라 주세요." };
  if (!categories.includes(category)) return { ok: false, message: "항목을 목록에서 고르세요." };
  if (!/^\d+$/.test(amountText) || Number(amountText) === 0) return { ok: false, message: "금액을 숫자로 입력하세요. 예: 50000" };
  const amount = Number(amountText);
  if (!Number.isSafeInteger(amount) || amount > EXPENSE_AMOUNT_MAX) return { ok: false, message: "금액이 너무 커요. 100억 원까지 넣을 수 있어요." };
  if (memo.length > EXPENSE_MEMO_MAX) return { ok: false, message: `이름·메모는 ${EXPENSE_MEMO_MAX}자까지 넣을 수 있어요.` };
  return { ok: true, value: { date, amount, category, memo: memo || null } };
}

// ---------- 하루씩 마진 ----------

export type SaleItem = ReportSaleItem & { origin: "wing" | "order" };

export type ProfitDay = {
  date: string;
  /** 그날 매출(부가세 보기 적용). 매출 자료가 없으면 null */
  revenue: number | null;
  waiting: OrderChannel[];
  margin: SalesMargin<SaleItem>;
  /** 그날 광고비의 상품별·미배분 나누기(보여 주기용, 부가세 보기 적용) */
  ads: DayAds;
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
      ads: dayAds(day.date, sales.advertising, day.adItems ?? [], ctx.vat ?? "in", { savedAt: day.adSavedAt }),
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
  /** 쿠팡 광고비의 상품별·미배분 나누기(보여 주기만, 순수익 계산에는 쓰지 않음) */
  adSplit: PeriodAds;
  externalAds: CostLine;
  legacyAds: CostLine & { excluded: boolean };
  fixed: CostLine[];
  fixedTotal: number;
  /** 순수익 = 판매 마진 − 쿠팡 광고비 − 외부 광고비 − 고정지출(이번 달은 오늘까지 나간 것만) */
  netProfit: number | null;
  /** 이번 달인데 아직 안 나간 고정지출·비용(매달 며칠이 오늘 뒤인 항목, 날짜가 오늘 뒤인 직접 입력). 지난달은 빈 목록 */
  upcoming: CostEntry[];
  upcomingTotal: number;
  /** 월말 예상 순수익 = 순수익 − 아직 안 나간 비용. 아직 안 나간 비용이 없거나 순수익을 모르면 null */
  forecastNetProfit: number | null;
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
  const costs = monthCosts(month, expenses, recurring, { hasAdData, vat, today: options.today });
  const legacyCounted = !hasAdData;
  const fixedTotal = costs.fixed.reduce((s, l) => s + l.amount, 0) + (legacyCounted ? costs.legacyAds.amount : 0);
  const coupangAds = hasAdData ? adDays.reduce((s, d) => s + d.margin.advertising!, 0) : null;
  const waitingDays = sold.filter((d) => d.waiting.length > 0).length;
  const tentativeDays = sold.filter((d) => d.margin.tentative).length;
  const netProfit = salesMarginValue === null ? null : salesMarginValue - (coupangAds ?? 0) - costs.externalAds.amount - fixedTotal;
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
    adSplit: periodAds(inMonth.map((d) => d.ads)),
    externalAds: costs.externalAds,
    legacyAds: { ...costs.legacyAds, excluded: !legacyCounted && costs.legacyAds.entries.length > 0 },
    fixed: costs.fixed,
    fixedTotal,
    netProfit,
    upcoming: costs.upcoming,
    upcomingTotal: costs.upcomingTotal,
    forecastNetProfit: netProfit === null || costs.upcoming.length === 0 ? null : netProfit - costs.upcomingTotal,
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
  /**
   * 상품별 광고(단계 5). 광고집행 옵션에 붙은 광고비. 기간 안에 상품별 광고 자료가 하루도 없으면 null(모름),
   * 있으면 합계(그 자료에 없던 옵션은 0원). 간단 CSV만 있는 날의 광고비는 '상품 미배분 광고비'로 따로 본다.
   */
  advertising: number | null;
  /** 광고 수익률(고른 기준 1일·14일, 1 = 100%) = 광고 전환매출 ÷ 광고비 */
  adReturn: number | null;
  ad: OptionAd;
};

/** 옵션·상품의 광고 자세한 값 */
export type OptionAd = {
  window: AdWindow;
  revenue1d: number | null;
  revenue14d: number | null;
  /** 전환매출 자료가 있는 광고비(광고 수익률의 분모) */
  spend1d: number;
  spend14d: number;
  return1d: number | null;
  return14d: number | null;
  clicks: number | null;
  impressions: number | null;
  /** 전환매출 칸이 없는 보고서(신규 구매 고객 확보)의 광고비가 섞여 광고 수익률을 일부 광고비로만 계산함 */
  conversionPartial: boolean;
  /** 광고 후 마진 = 판매 마진 − 광고비. 둘 중 하나라도 모르면 null */
  afterAds: number | null;
  /** 손익분기 광고 수익률(1 = 100%) = 1 ÷ 광고 전 마진율. 마진율을 모르거나 0 이하면 null */
  breakEven: number | null;
  /** below: 광고 수익률이 손익분기보다 낮음, no_margin: 판매 마진율이 0 이하인데 광고비를 씀, no_sales: 판매 없이 광고비만 씀 */
  warning: AdWarning;
  /** 이 기간에 판매가 없고 광고비만 있는 옵션(판매 마진은 null, 광고 후 마진 = −광고비) */
  adOnly: boolean;
  /**
   * 옵션별 광고비가 기간 일부만 덮음: 간단 CSV만 있는 날·합계 없는 날 partialDays 일이 있다. 그날 광고비는 상품에 안 붙어
   * 광고비가 적게, 광고 후 마진이 크게 보일 수 있으므로 광고 값·경고는 '일부 기간 기준'으로만 보여 준다.
   */
  partial: boolean;
  partialDays: number;
  /** 14일 전환매출이 아직 쌓이는 중인 날이 섞임('집계 중'). 14일 기준이면 광고 손해 경고에서 뺀다 */
  conversionOpen: boolean;
};

export type AdWarning = "below" | "no_margin" | "no_sales" | null;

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

/** 옵션·상품 광고 값. sums: 기간 동안 그 옵션(들)의 광고 합, adKnown: 기간 안에 상품별 광고 자료가 하루라도 있는지 */
function optionAd(sums: AdOption | null, adKnown: boolean, margin: number | null, marginRate: number | null, sold: boolean,
  window: AdWindow, partialDays: number): { advertising: number | null; adReturn: number | null; ad: OptionAd } {
  const advertising = sums ? sums.amount : adKnown ? 0 : null;
  const return1d = sums ? adReturn(sums, "1d") : null;
  const return14d = sums ? adReturn(sums, "14d") : null;
  const chosen = window === "1d" ? return1d : return14d;
  const breakEven = breakEvenAdReturn(marginRate);
  const spent = (advertising ?? 0) > 0;
  const conversionOpen = Boolean(sums?.open14d);
  // 14일 전환매출이 아직 쌓이는 중이면 14일 기준 광고 수익률은 낮게 나오므로 '광고 손해'로 단정하지 않는다.
  const comparable = !(window === "14d" && conversionOpen);
  const warning: AdWarning = !spent ? null : !sold ? "no_sales"
    : margin !== null && margin <= 0 ? "no_margin"
    : comparable && breakEven !== null && chosen !== null && chosen < breakEven ? "below" : null;
  return {
    advertising, adReturn: chosen,
    ad: {
      window, revenue1d: sums?.revenue1d ?? null, revenue14d: sums?.revenue14d ?? null, spend1d: sums?.spend1d ?? 0, spend14d: sums?.spend14d ?? 0,
      return1d, return14d, clicks: sums?.clicks ?? null, impressions: sums?.impressions ?? null,
      conversionPartial: sums ? conversionPartial(sums) : false,
      afterAds: !sold && spent ? -advertising! : margin === null || advertising === null ? null : margin - advertising,
      breakEven, warning, adOnly: spent && !sold,
      partial: advertising !== null && partialDays > 0, partialDays: advertising === null ? 0 : partialDays, conversionOpen,
    },
  };
}

/** 옵션 광고 값을 다시 AdOption 모양으로(상품 묶음 합계용) */
const adSums = (o: OptionProfit): AdOption | null => (o.advertising === null ? null : {
  vendorItemId: o.vendorItemId, name: o.name, amount: o.advertising, revenue1d: o.ad.revenue1d, revenue14d: o.ad.revenue14d,
  spend1d: o.ad.spend1d, spend14d: o.ad.spend14d, clicks: o.ad.clicks, impressions: o.ad.impressions, open14d: o.ad.conversionOpen,
});

export type ProductProfitOptions = {
  /** 광고 수익률 기준(기본 14일) */
  adWindow?: AdWindow;
  /** 판매 없이 광고만 한 옵션을 같은 재고 상품으로 묶기 위한 찾기(margin-context 의 원가·등급 자료) */
  lookup?: (vendorItemId: string) => { sku: string | null; grade: Grade | null };
};

/**
 * 기간 안의 상품별 손익: 옵션(같은 판매방식)마다 여러 날을 더하고, 같은 재고 상품(SKU)의 등급 옵션은 한 상품 아래로,
 * 연결 안 된 옵션은 상품명으로 묶는다(margin.ts groupByProduct 와 같은 규칙).
 * 판 것이 없는 줄(수량 0·매출 0)은 뺀다. 마진은 아는 줄만 더하고, 모르는 줄의 매출은 pendingRevenue.
 * 광고비(단계 5)는 광고집행 옵션ID가 같은 옵션에 붙인다. 같은 옵션ID가 판매방식별로 둘이면 매출이 큰 쪽에 붙인다.
 * 기간에 판매는 없고 광고비만 있는 옵션도 줄로 넣는다(판매 마진은 null 이지만 대기로 세지 않음, 광고 후 마진 = −광고비).
 * 상품·전체 판매 마진에는 넣지 않는다(판 옵션이 모두 대기이면 상품 판매 마진은 계산 대기 그대로).
 */
export function productProfit(days: ProfitDay[], sort: MarginSort = "revenue", options: ProductProfitOptions = {}): ProductProfit[] {
  const window = options.adWindow ?? "14d";
  const byOption = new Map<string, { rows: MarginRow<SaleItem>[]; last: string }>();
  for (const day of days) {
    for (const row of day.margin.rows) {
      if (row.quantity === 0 && row.amount === 0) continue;
      const key = `${row.vendorItemId}|${row.channel ?? ""}`;
      const entry = byOption.get(key) ?? { rows: [], last: day.date };
      entry.rows.push(row);
      entry.last = day.date;
      byOption.set(key, entry);
    }
  }
  const ads = periodAds(days.map((d) => d.ads));
  const adById = new Map(ads.options.map((o) => [o.vendorItemId, o]));
  const compare = sort === "margin" ? byMargin : byRevenue;
  const sales = [...byOption.entries()].map(([key, { rows }]) => {
    const known = rows.filter((r) => r.margin !== null);
    const pending = rows.filter((r) => r.margin === null);
    const latest = rows[rows.length - 1];
    const named = [...rows].reverse().find((r) => r.origin === "wing") ?? latest;
    const margin = known.length ? known.reduce((s, r) => s + r.margin!, 0) : null;
    const knownRevenue = known.reduce((s, r) => s + r.revenue, 0);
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
      margin, knownRevenue, marginRate: rateOf(margin, knownRevenue),
      pendingRevenue: pending.reduce((s, r) => s + r.revenue, 0),
      missing: [...new Set(pending.flatMap((r) => r.missing))],
      tentative: rows.some((r) => r.origin === "order"),
    };
  });
  // 광고비를 붙일 옵션: 같은 옵션ID 중 매출이 큰 것
  const adTarget = new Map<string, string>();
  for (const o of [...sales].sort((a, b) => b.revenue - a.revenue)) if (!adTarget.has(o.vendorItemId)) adTarget.set(o.vendorItemId, o.key);
  const list: OptionProfit[] = sales.map((o) => {
    const sums = adTarget.get(o.vendorItemId) === o.key ? adById.get(o.vendorItemId) ?? null : null;
    return { ...o, warning: warningOf(o.margin, o.marginRate),
      ...optionAd(sums, ads.hasOptions, o.margin, o.marginRate, o.quantity !== 0 || o.revenue !== 0, window, ads.partialDays) };
  });
  // 판매 없이 광고비만 있는 옵션
  const adOnly: OptionProfit[] = ads.options.filter((a) => !adTarget.has(a.vendorItemId)).map((a) => {
    const info = options.lookup?.(a.vendorItemId) ?? { sku: null, grade: null };
    return {
      key: `${a.vendorItemId}|ad`, vendorItemId: a.vendorItemId, channel: null, name: a.name, productName: null,
      sku: info.sku, grade: info.grade, resale: Boolean(info.grade && info.grade !== "new"),
      quantity: 0, revenue: 0, fee: 0, logistics: 0, cost: 0, margin: null, knownRevenue: 0, marginRate: null,
      pendingRevenue: 0, missing: [], tentative: false, warning: null,
      ...optionAd(a, true, null, null, false, window, ads.partialDays),
    };
  });
  const groups = new Map<string, OptionProfit[]>();
  for (const option of list) {
    const label = (option.productName || option.name).trim();
    const key = option.sku ? `sku:${option.sku}` : label ? `name:${label}` : `option:${option.vendorItemId}`;
    groups.set(key, [...(groups.get(key) ?? []), option]);
  }
  const labels = [...groups.keys()].filter((k) => k.startsWith("name:")).map((k) => k.slice(5)).sort((a, b) => b.length - a.length);
  for (const option of adOnly) {
    // 재고 상품으로 묶이거나, 광고 보고서의 상품명이 '상품명, 옵션'이면 판매된 같은 상품 아래로 넣는다.
    const label = !option.sku ? labels.find((l) => option.name === l || option.name.startsWith(l + ",")) : undefined;
    if (label) {
      option.productName = label;
      option.name = option.name.slice(label.length).replace(/^,\s*/, "").trim();
    }
    const key = option.sku ? `sku:${option.sku}` : label ? `name:${label}` : option.name ? `name:${option.name}` : `option:${option.vendorItemId}`;
    groups.set(key, [...(groups.get(key) ?? []), option]);
  }
  return [...groups.entries()].map(([key, opts]): ProductProfit => {
    const totals = addUp(opts);
    const main = opts.find((o) => !o.resale && (o.grade ?? "new") === "new" && o.productName)
      ?? opts.find((o) => o.productName) ?? opts.find((o) => !o.resale) ?? opts[0];
    const marginRate = rateOf(totals.margin, totals.knownRevenue);
    const sums = opts.map(adSums).filter((a): a is AdOption => a !== null);
    const merged = sums.length ? mergeAdOptions(sums.map((a) => ({ ...a, vendorItemId: key })))[0] : null;
    const adKnown = opts.some((o) => o.advertising !== null);
    return {
      key, name: (main.productName || main.name).trim() || "상품명 자료 없음", sku: opts[0].sku,
      ...totals, marginRate, warning: warningOf(totals.margin, marginRate),
      options: [...opts].sort(compare),
      pendingCount: opts.filter((o) => !o.ad.adOnly && (o.pendingRevenue !== 0 || o.margin === null)).length,
      ...optionAd(merged, adKnown, totals.margin, marginRate, totals.quantity !== 0 || totals.revenue !== 0, window, ads.partialDays),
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
