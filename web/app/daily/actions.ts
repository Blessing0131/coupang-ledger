"use server";

import { revalidatePath } from "next/cache";
import { validReport, type ParsedDailyReport } from "@/lib/daily-reports";
import { dayLabel } from "@/lib/format";
import { missingRelation, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

export async function importDailyReport(rows: ParsedDailyReport[]) {
  const db = await signedInClient();
  const today = todayKst();
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 3660
    || !rows.every((row) => validReport(row, today))) {
    return { message: "날짜와 금액을 확인해 주세요. 오늘까지의 일별 자료를 올릴 수 있습니다." };
  }
  const savedAt = new Date().toISOString();
  // 정해진 칸만 골라 저장한다(브라우저가 보낸 다른 값은 버린다).
  const reports = rows.map((row) => ({
    report_date: row.report_date, source: row.source, amount: row.amount, quantity: row.quantity, saved_at: savedAt,
    sales_items: row.source === "ads_products"
      ? row.sales_items.map(({ vendorItemId, name, amount, quantity, conversionRevenue1d, conversionRevenue14d, clicks, impressions }) => ({
        vendorItemId, name, amount, quantity, conversionRevenue1d, conversionRevenue14d, clicks, impressions,
      }))
      : row.sales_items?.map(({ vendorItemId, name, amount, quantity, productName, channel, grossAmount, cancelAmount, cancelQuantity }) => ({
        vendorItemId, name, amount, quantity, productName, channel, grossAmount, cancelAmount, cancelQuantity,
      })) ?? null,
  }));
  const { error } = await db.from("daily_reports").upsert(reports, { onConflict: "owner_id,report_date,source", defaultToNull: false });
  if (error) return { message: missingRelation(error)
    ? "운영 장부에 일별 자료 저장 표가 아직 설치되지 않았습니다."
    : error.code === "23514" && rows.some((row) => row.source === "ads_products")
    ? "상품별 광고비를 저장하려면 Supabase SQL Editor에서 daily_reports_ads_products.sql을 먼저 실행해 주세요."
    : "자료를 저장하지 못했습니다. 다시 시도해 주세요." };
  revalidatePath("/daily");
  const unit = rows.every((row) => row.source === "ads_archive_month") ? "개월" : "일";
  const days = [...new Set(rows.map((row) => row.report_date))].sort();
  const products = rows.some((row) => row.source === "ads_products") ? " 광고 상품별 광고비도 함께 저장했습니다." : "";
  if (days.length === 1 && unit === "일") return { message: `${dayLabel(days[0])} 자료를 저장했습니다.${products}` };
  return { message: `${days.length.toLocaleString("ko-KR")}${unit}의 자료를 저장했습니다.${products}` };
}
