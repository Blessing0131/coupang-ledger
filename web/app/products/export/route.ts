import { getSnapshot, supabaseEnabled } from "@/lib/data";
import { exportFileName, productSheet, unitemizedNote } from "@/lib/export-format";
import { vatView } from "@/lib/margin";
import { pickPeriod } from "@/lib/profit";
import { loadProductProfit } from "@/lib/supabase/profit";
import { downloadHeaders, writeXlsx } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/** 상품별 손익 엑셀. 화면과 같은 ?period=&from=&to=&vat= */
export async function GET(request: Request) {
  if (!supabaseEnabled()) return new Response("장부 서버를 연결하면 내려받을 수 있어요.", { status: 404 });
  const snapshot = await getSnapshot();
  if (!snapshot) return new Response("장부 자료가 아직 없어요.", { status: 404 });
  const params = new URL(request.url).searchParams;
  const period = pickPeriod({ period: params.get("period"), from: params.get("from"), to: params.get("to") }, snapshot.today);
  const vat = vatView(params.get("vat"));
  const data = await loadProductProfit(snapshot, period.from, period.to, vat);
  const label = `${period.from}~${period.to}${vat === "ex" ? " (부가세 제외 ÷1.1 어림값)" : " (부가세 포함)"}`;
  const body = writeXlsx([productSheet(data.products, label, unitemizedNote(data.unitemized), data.ads)]);
  return new Response(body as BodyInit, {
    headers: downloadHeaders(exportFileName("products", `${period.from}_${period.to}${vat === "ex" ? "_부가세제외" : ""}`)),
  });
}
