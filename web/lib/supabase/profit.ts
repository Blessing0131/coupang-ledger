import type { Snapshot } from "@/lib/data";
import type { RawDailyReport } from "@/lib/daily-reports";
import { salesMonthDays, type SalesDay } from "@/lib/daily-sales";
import type { AdWindow } from "@/lib/ad-allocation";
import { periodAds } from "@/lib/ad-allocation";
import { type MarginContext, type VatView } from "@/lib/margin";
import { marginContext } from "@/lib/margin-context";
import {
  hasMonthData, monthEnd, monthProfit, orderOnlyDays, unitemizedSales, monthsBetween, previousMonth, productProfit, profitDays,
  type ExpenseEntry, type MonthProfit, type ProductProfit, type RecurringItem, type UnitemizedSales,
} from "@/lib/profit";
import { loadMarginData } from "@/lib/supabase/margin";
import { fetchAll, fetchAllIfExists, missingRelation } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";
import type { MarginSort } from "@/lib/margin";

type Client = Awaited<ReturnType<typeof signedInClient>>;

/**
 * 기간의 일별 자료(Wing 판매 파일·광고 보고서)를 /daily 와 같은 SalesDay 로 만든다. daily_reports 표가 없으면 null.
 * 자료 종류(source)는 거르지 않고 모두 읽는다. 어떤 종류를 매출·광고비로 쓸지는 daily-sales.ts(salesMonthDays)가 정한다.
 */
export async function loadSalesDays(db: Client, from: string, to: string): Promise<SalesDay[] | null> {
  let reports: RawDailyReport[];
  try {
    reports = await fetchAll<RawDailyReport>((a, b) => db.from("daily_reports")
      .select("report_date,source,amount,quantity,sales_items,saved_at")
      .gte("report_date", from).lte("report_date", to).order("report_date").order("source").range(a, b));
  } catch (error) {
    if (missingRelation(error)) return null;
    throw error;
  }
  return monthsBetween(from, to).flatMap((month) =>
    salesMonthDays(month, reports.filter((r) => r.report_date.slice(0, 7) === month)))
    .filter((day) => day.date >= from && day.date <= to);
}

const missingColumn = (error: unknown) => Boolean(error && typeof error === "object" && "code" in error
  && (error.code === "42703" || error.code === "PGRST204"));

/** 비용 입력(recurring_expenses.sql 실행 전이면 recurring_id 없이) */
async function loadExpenses(db: Client, from: string, to: string) {
  const read = (columns: string) => fetchAllIfExists<ExpenseEntry>((a, b) => db.from("expenses").select(columns)
    .gte("expense_date", from).lte("expense_date", to).order("expense_date").order("id").range(a, b) as unknown as
      PromiseLike<{ data: ExpenseEntry[] | null; error: unknown }>);
  try {
    return await read("id,expense_date,category,amount,memo,recurring_id");
  } catch (error) {
    if (missingColumn(error)) return read("id,expense_date,category,amount,memo");
    throw error;
  }
}

/** 비용 입력과 매달 나가는 돈. recurring 은 recurring_expenses.sql 실행 전이면 null. */
export async function loadCosts(db: Client, from: string, to: string) {
  const [expenses, recurring] = await Promise.all([
    loadExpenses(db, from, to),
    fetchAllIfExists<RecurringItem>((a, b) => db.from("recurring_expenses")
      .select("id,category,name,amount,start_month,end_month,day_of_month,memo").order("id").range(a, b)),
  ]);
  return {
    expenses: (expenses ?? []).map((e) => ({ ...e, amount: Number(e.amount) })),
    expensesInstalled: expenses !== null,
    recurring: recurring?.map((r) => ({ ...r, amount: Number(r.amount), day_of_month: r.day_of_month === null ? null : Number(r.day_of_month) })) ?? null,
  };
}

export type MonthProfitData = {
  current: MonthProfit;
  previous: MonthProfit | null;
  products: ProductProfit[];
  unitemized: UnitemizedSales;
  reportsInstalled: boolean;
  recurringInstalled: boolean;
  costsInstalled: boolean;
  basisInstalled: boolean;
};

/** 월 손익(이번 달 + 지난달 비교)과 그 달 상품별 손익. 이번 달은 오늘까지. */
export async function loadMonthProfit(snapshot: Snapshot, month: string, vat: VatView): Promise<MonthProfitData> {
  const db = await signedInClient();
  const prev = previousMonth(month);
  const from = `${prev}-01`;
  const to = [monthEnd(month), snapshot.today].sort()[0];
  const [days, margin, costs] = await Promise.all([
    loadSalesDays(db, from, to), loadMarginData(db, from), loadCosts(db, from, monthEnd(month)),
  ]);
  const ctx = marginContext(margin, vat);
  const all = profitDays(days ?? orderOnlyDays(from, to), snapshot.orderPreviews ?? {}, ctx, from, to);
  const current = all.filter((d) => d.date >= `${month}-01`);
  const before = all.filter((d) => d.date < `${month}-01`);
  const recurring = costs.recurring ?? [];
  const previous = monthProfit(prev, before, costs.expenses, recurring, vat, { today: snapshot.today });
  return {
    current: monthProfit(month, current, costs.expenses, recurring, vat, { today: snapshot.today }),
    // 지난달 매출·비용이 하나도 없으면 비교하지 않는다('—')
    previous: hasMonthData(previous) ? previous : null,
    products: productProfit(current, "revenue", { lookup: optionLookup(ctx, to) }),
    unitemized: unitemizedSales(current),
    reportsInstalled: days !== null, recurringInstalled: costs.recurring !== null,
    costsInstalled: margin.costsInstalled, basisInstalled: margin.basisInstalled,
  };
}

/** 판매 없이 광고만 한 옵션을 재고 상품(SKU)·등급으로 묶기 위한 찾기 */
const optionLookup = (ctx: MarginContext, day: string) => (id: string) => ({ sku: ctx.unitCost(id, day).sku, grade: ctx.grade?.(id) ?? null });

/** 기간 상품별 손익. ads: 기간 광고비의 상품별·미배분 나누기 */
export async function loadProductProfit(snapshot: Snapshot, from: string, to: string, vat: VatView, sort: MarginSort = "revenue",
  adWindow: AdWindow = "14d") {
  const db = await signedInClient();
  const [days, margin] = await Promise.all([loadSalesDays(db, from, to), loadMarginData(db, from)]);
  const ctx = marginContext(margin, vat);
  const list = profitDays(days ?? orderOnlyDays(from, to), snapshot.orderPreviews ?? {}, ctx, from, to);
  return {
    products: productProfit(list, sort, { adWindow, lookup: optionLookup(ctx, to) }),
    unitemized: unitemizedSales(list),
    ads: periodAds(list.map((d) => d.ads)),
    days: list,
    reportsInstalled: days !== null,
    costsInstalled: margin.costsInstalled,
  };
}
