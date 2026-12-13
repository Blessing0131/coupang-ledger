"use server";

import { revalidatePath } from "next/cache";
import { validRgLine, type RgSettlementLine } from "@/lib/rg-settlement";
import { missingRelation } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

const KEY = "report_type,order_id,shipment_id,vendor_item_id,transaction_type,recognized_on,seq";

/** 로켓그로스 정산 리포트 줄 저장. 화면에서 나눠서(한 번에 최대 1000줄) 보낸다. 같은 줄은 덮어쓴다. */
export async function importRgSettlementLines(lines: RgSettlementLine[]) {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 1000 || !lines.every(validRgLine)) {
    return { ok: false, message: "리포트 내용을 확인해 주세요. 저장할 수 없는 줄이 있어요." };
  }
  const db = await signedInClient();
  const uploadedAt = new Date().toISOString();
  // 정해진 칸만 골라 저장한다.
  const rows = lines.map((l) => ({
    report_type: l.report_type, order_id: l.order_id, shipment_id: l.shipment_id, vendor_item_id: l.vendor_item_id,
    transaction_type: l.transaction_type, recognized_on: l.recognized_on, seq: l.seq, settlement_type: l.settlement_type,
    product_name: l.product_name, option_name: l.option_name, quantity: l.quantity, sales_amount: l.sales_amount,
    fee_won: l.fee_won, fee_vat_won: l.fee_vat_won, cost_won: l.cost_won, size_tier: l.size_tier, cycle_end: l.cycle_end,
    uploaded_at: uploadedAt,
  }));
  const { error } = await db.from("rg_settlement_lines").upsert(rows, { onConflict: KEY });
  if (error) {
    return { ok: false, message: missingRelation(error)
      ? "정산 리포트 저장 표가 아직 없어요. Supabase SQL Editor에서 rg_settlement.sql을 한 번 실행해 주세요."
      : "저장하지 못했어요. 다시 시도해 주세요." };
  }
  revalidatePath("/lab/rg-settlement");
  return { ok: true, message: "" };
}
