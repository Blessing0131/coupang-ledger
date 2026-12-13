"use server";

import { revalidatePath } from "next/cache";
import { validRgLine, validRgUpload, type RgSettlementLine, type RgUpload } from "@/lib/rg-settlement";
import { missingRelation } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

const KEY = "report_type,order_id,shipment_id,vendor_item_id,transaction_type,recognized_on,seq";
const NOT_INSTALLED = "정산 리포트 저장 표가 아직 없거나 예전 것이에요. Supabase SQL Editor에서 rg_settlement.sql을 한 번 실행해 주세요.";

type UploadStart = Omit<RgUpload, "upload_id" | "saved_lines" | "uploaded_at">;

/**
 * 파일 하나 올리기를 시작한다. 같은 종류·같은 정산주기·같은 파일 내용으로 예전에 올린 기록이 있으면
 * 그 기록을 먼저 지운다(그 업로드로 들어온 줄도 함께 지워져, 줄 수가 줄어도 예전 줄이 남지 않음).
 */
export async function startRgUpload(upload: UploadStart) {
  if (!validRgUpload(upload)) return { ok: false as const, message: "리포트 정보를 확인해 주세요." };
  const db = await signedInClient();
  let earlier = db.from("rg_settlement_uploads").delete()
    .eq("report_kind", upload.report_kind).eq("file_hash", upload.file_hash);
  earlier = upload.cycle_end === null ? earlier.is("cycle_end", null) : earlier.eq("cycle_end", upload.cycle_end);
  const removed = await earlier;
  if (removed.error) {
    return { ok: false as const, message: missingRelation(removed.error) ? NOT_INSTALLED : "저장하지 못했어요. 다시 시도해 주세요." };
  }
  const { data, error } = await db.from("rg_settlement_uploads").insert({
    report_kind: upload.report_kind, cycle_end: upload.cycle_end, file_hash: upload.file_hash, file_name: upload.file_name,
    expected_lines: upload.expected_lines, skipped_lines: upload.skipped_lines, incomplete_options: upload.incomplete_options,
  }).select("upload_id").single();
  if (error || !data) return { ok: false as const, message: "저장하지 못했어요. 다시 시도해 주세요." };
  return { ok: true as const, uploadId: String(data.upload_id) };
}

/** 로켓그로스 정산 리포트 줄 저장. 화면에서 나눠서(한 번에 최대 1000줄) 보낸다. 같은 줄은 덮어쓴다. */
export async function importRgSettlementLines(uploadId: string, lines: RgSettlementLine[]) {
  if (typeof uploadId !== "string" || !/^[0-9a-f-]{36}$/.test(uploadId)
    || !Array.isArray(lines) || lines.length < 1 || lines.length > 1000 || !lines.every(validRgLine)) {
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
    upload_id: uploadId, uploaded_at: uploadedAt,
  }));
  const { error } = await db.from("rg_settlement_lines").upsert(rows, { onConflict: KEY });
  if (error) {
    return { ok: false, message: missingRelation(error) ? NOT_INSTALLED : "저장하지 못했어요. 다시 시도해 주세요." };
  }
  // 저장된 줄 수를 업로드 기록에 남긴다(예상 줄 수와 다르면 화면에 '일부만 저장됨').
  const counted = await db.from("rg_settlement_lines").select("upload_id", { count: "exact", head: true }).eq("upload_id", uploadId);
  if (!counted.error && counted.count !== null) {
    await db.from("rg_settlement_uploads").update({ saved_lines: counted.count }).eq("upload_id", uploadId);
  }
  revalidatePath("/lab/rg-settlement");
  return { ok: true, message: "" };
}
