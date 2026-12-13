import { getSnapshot, pickMonth, supabaseEnabled } from "@/lib/data";
import { costSheet, exportFileName, monthSheet, productSheet, unitemizedNote } from "@/lib/export-format";
import { vatView } from "@/lib/margin";
import { loadMonthProfit } from "@/lib/supabase/profit";
import { downloadHeaders, writeXlsx } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/** 월 손익 엑셀: 월 손익 · 상품별 손익 · 비용 내역 시트. ?month=2026-12&vat=ex */
export async function GET(request: Request) {
  if (!supabaseEnabled()) return new Response("장부 서버를 연결하면 내려받을 수 있어요.", { status: 404 });
  const snapshot = await getSnapshot();
  if (!snapshot) return new Response("장부 자료가 아직 없어요.", { status: 404 });
  const params = new URL(request.url).searchParams;
  const month = pickMonth(snapshot, params.get("month") ?? undefined);
  const vat = vatView(params.get("vat"));
  const data = await loadMonthProfit(snapshot, month, vat);
  const label = `${month}${vat === "ex" ? "_부가세제외" : ""}`;
  const body = writeXlsx([
    monthSheet(data.current, data.previous),
    productSheet(data.products, `${month}-01 ~ ${data.current.through ?? month}${vat === "ex" ? " (부가세 제외 ÷1.1 어림값)" : " (부가세 포함)"}`,
      unitemizedNote(data.unitemized), data.current.adSplit),
    costSheet(data.current),
  ]);
  return new Response(body as BodyInit, { headers: downloadHeaders(exportFileName("month", label)) });
}
