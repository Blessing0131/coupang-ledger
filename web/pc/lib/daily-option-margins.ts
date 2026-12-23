import type { DailyMargin, ReportSaleItem } from "./ledger-core";
import { PARCEL_BILL, type ExpenseInput } from "./expenses.ts";
import { calculateOptionMargin, optionPurchaseAsOf, sellerUnitMargin, type OptionMarginInput } from "./option-margins.ts";

const toCents = (value: number) => Math.round(value * 100);

function matchesWingTotals(day: DailyMargin, items: ReportSaleItem[]) {
  return day.wingQuantity !== null && day.wingSales !== null
    && items.reduce((sum, item) => sum + item.quantity, 0) === day.wingQuantity
    && items.reduce((sum, item) => sum + toCents(item.amount), 0) === toCents(day.wingSales);
}

export function mondayCalendarWeeks<T extends { date: string }>(month: string, days: T[]) {
  const [year, number] = month.split("-").map(Number);
  const offset = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const byDate = new Map(days.map((day) => [day.date, day]));
  return Array.from({ length: Math.ceil((length + offset) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const dayNumber = week * 7 + column - offset + 1;
      if (dayNumber < 1 || dayNumber > length) return null;
      const date = `${month}-${String(dayNumber).padStart(2, "0")}`;
      return { date, dayNumber, report: byDate.get(date) };
    }));
}

export function dailyOptionMargin(day: DailyMargin, options: ReadonlyMap<string, OptionMarginInput>) {
  const candidates = day.reconciledSales;
  const reconciled = day.wingSource === "wing_summary" && candidates?.items.length
    && matchesWingTotals(day, candidates.items) ? candidates : undefined;
  const reportItems = day.wingSource === "wing_products" ? day.wingItems : reconciled?.items;
  const archive = day.workbookMarginArchive;
  const items = (reportItems ?? []).map((item) => {
    const option = options.get(item.vendorItemId);
    const purchase = option && optionPurchaseAsOf(option.purchases, day.date);
    const stored = option ? calculateOptionMargin(option, purchase).margin : null;
    const seller = item.channel === "seller" && option?.channel === "domestic";
    const included = seller && option.fixedUnitMargin !== undefined ? option.includedParcelCost ?? 0 : 0;
    const unitMargin = stored === null ? null : sellerUnitMargin(stored, included);
    // 수량 0인데 금액이 남은 줄(부분 환불 등)은 개당 마진으로 계산할 수 없다. 0원으로 넘기지 않는다.
    const marginCents = item.quantity === 0 ? (toCents(item.amount) === 0 ? 0 : null) : unitMargin === null ? null : toCents(unitMargin) * item.quantity;
    const parcelPerUnit = unitMargin === stored ? included : 0;
    return { ...item, unitMargin, marginCents, parcelCents: toCents(parcelPerUnit) * item.quantity };
  });
  const hasUnpricedItems = items.some((item) => item.marginCents === null);
  const archiveCents = day.wingSource === "wing_summary" && (!reconciled || hasUnpricedItems) && archive
    && day.wingSales !== null && day.wingSales !== 0 && toCents(archive.revenue) === toCents(day.wingSales)
    ? toCents(archive.margin) : null;
  const zeroSales = day.wingSource !== undefined && day.wingQuantity === 0 && day.wingSales === 0 && items.length === 0;
  const hasPricedSales = archiveCents !== null || items.some((item) => item.quantity !== 0 && item.marginCents !== null);
  const breakdownMatches = Array.isArray(reportItems) && matchesWingTotals(day, reportItems);
  const salesComplete = archiveCents !== null || zeroSales || (breakdownMatches && !hasUnpricedItems);
  const salesCents = archiveCents ?? (salesComplete || hasPricedSales
    ? items.reduce((sum, item) => sum + (item.marginCents ?? 0), 0) : null);
  const adCents = day.advertisingSpend === null ? null : toCents(day.advertisingSpend);
  const source = archiveCents !== null ? "workbook" as const : reconciled?.source;
  return {
    date: day.date, items, source, reconciledSource: reconciled?.source, salesComplete, hasPricedSales, salesCents, adCents,
    parcelCents: archiveCents === null ? items.reduce((sum, item) => sum + item.parcelCents, 0) : 0,
    afterAdCents: salesCents === null || adCents === null ? null : salesCents - adCents,
  };
}

export function monthlyOperatingMargin(period: ReturnType<typeof monthlyOptionMargin>,
  expenses: ReadonlyArray<Pick<ExpenseInput, "category" | "amount">>) {
  const operating = expenses.filter((expense) => expense.category !== "광고비");
  const expenseCents = operating.reduce((total, expense) => total + toCents(Number(expense.amount)), 0);
  const hasParcelBill = operating.some((expense) => expense.category === PARCEL_BILL);
  return {
    expenseCents, hasParcelBill, hasExpenses: operating.length > 0,
    complete: period.complete,
    finalCents: period.afterAdCents === null ? null : period.afterAdCents - expenseCents,
  };
}

export function monthlyOptionMargin(days: DailyMargin[], options: ReadonlyMap<string, OptionMarginInput>, today: string,
  workbookAdvertising: number | undefined) {
  const elapsed = days.filter((day) => day.date <= today);
  const daily = elapsed.map((day) => dailyOptionMargin(day, options));
  const completeSalesDays = daily.filter((day) => day.salesComplete).length;
  const completeSales = elapsed.length > 0 && completeSalesDays === elapsed.length;
  const knownAdDays = daily.filter((day) => day.adCents !== null).length;
  const dayAdsCents = daily.reduce((sum, day) => sum + (day.adCents ?? 0), 0);
  const usesWorkbook = workbookAdvertising != null && !elapsed.some((day) => day.advertisingSource === "ads_growth");
  const adCents = usesWorkbook ? toCents(workbookAdvertising) : knownAdDays > 0 ? dayAdsCents : null;
  const adsComplete = elapsed.length > 0 && (usesWorkbook || knownAdDays === elapsed.length);
  const salesCents = completeSales || daily.some((day) => day.hasPricedSales)
    ? daily.reduce((sum, day) => sum + (day.salesCents ?? 0), 0) : null;
  const quantityDays = elapsed.filter((day) => day.wingQuantity !== null).length;
  const revenue = elapsed.flatMap((day) => day.wingSales === null ? [] : [toCents(day.wingSales)]);
  return {
    daily, elapsedDays: elapsed.length, completeSalesDays, complete: completeSales && adsComplete,
    orderDays: daily.filter((day) => day.source === "orders").length,
    settlementDays: daily.filter((day) => day.source === "settlements").length,
    workbookDays: daily.filter((day) => day.source === "workbook").length,
    quantity: quantityDays ? elapsed.reduce((sum, day) => sum + (day.wingQuantity ?? 0), 0) : null,
    revenueCents: revenue.length ? revenue.reduce((sum, amount) => sum + amount, 0) : null,
    revenueDays: revenue.length,
    knownAdDays, dayAdsCents, usesWorkbook, salesCents, adCents,
    afterAdCents: salesCents === null || adCents === null ? null : salesCents - adCents,
  };
}
