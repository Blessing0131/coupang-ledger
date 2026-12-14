import type { AdProductsReport, RawDailyReport } from "../daily-reports";
import { missingRelation } from "./read";
import { signedInClient } from "./server";

export async function loadDailyReports(month: string, through: string): Promise<(RawDailyReport | AdProductsReport)[] | null> {
  const db = await signedInClient();
  const [year, monthNumber] = month.split("-").map(Number);
  const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const { data, error } = await db.from("daily_reports").select("report_date,source,amount,quantity,sales_items,saved_at")
    .in("source", ["wing_products", "wing_seller", "wing_growth", "wing_summary", "ads_growth", "ads_archive", "ads_pa", "ads_nca",
      "ads_products_pa", "ads_products_nca"])
    .gte("report_date", month + "-01").lt("report_date", nextMonth).lte("report_date", through)
    .order("report_date").order("source");
  if (missingRelation(error)) return null;
  if (error) throw error;
  return (data ?? []) as (RawDailyReport | AdProductsReport)[];
}
