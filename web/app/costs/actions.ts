"use server";

import { revalidatePath } from "next/cache";
import { signedInClient } from "@/lib/supabase/server";
import { missingRelation } from "@/lib/supabase/read";

export type RuleState = { ok: boolean; message: string } | null;

const optionId = (value: FormDataEntryValue | null) => {
  const text = String(value ?? "");
  return /^\d{1,30}$/.test(text) ? text : null;
};
const day = (value: FormDataEntryValue | null) => {
  const text = String(value ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text + "T00:00:00Z")) ? text : null;
};
/** 빈칸이면 null, 숫자가 아니면 undefined */
function won(value: FormDataEntryValue | null): number | null | undefined {
  const text = String(value ?? "").replace(/[,\s원]/g, "");
  if (!text) return null;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) return undefined;
  return Number(text);
}
function percent(value: FormDataEntryValue | null): number | null | undefined {
  const text = String(value ?? "").replace(/[\s%]/g, "");
  if (!text) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || Number(text) > 100) return undefined;
  return Number(text);
}

export async function saveCostRule(_prev: RuleState, form: FormData): Promise<RuleState> {
  const id = optionId(form.get("vendorItemId"));
  const from = form.get("scope") === "all" ? "2000-01-01" : day(form.get("from"));
  const feePct = percent(form.get("feePct"));
  const logistics = won(form.get("logistics"));
  const packing = won(form.get("packing"));
  const memo = String(form.get("memo") ?? "").trim().slice(0, 200) || null;
  if (!id) return { ok: false, message: "옵션을 찾을 수 없어요." };
  if (!from) return { ok: false, message: "적용 시작일을 고르세요." };
  if (feePct === undefined) return { ok: false, message: "수수료율은 0~100 사이 숫자로 입력하세요. 예: 10.8" };
  if (logistics === undefined) return { ok: false, message: "물류비는 원 단위 숫자로 입력하세요. 예: 2600" };
  if (packing === undefined) return { ok: false, message: "포장비는 원 단위 숫자로 입력하세요. 예: 300" };

  const db = await signedInClient();
  const { error } = await db.from("option_cost_rules").upsert({
    vendor_item_id: id, effective_from: from, fee_pct: feePct, logistics_won: logistics, packing_won: packing ?? 0,
    vat_excluded: form.get("vatExcluded") === "on", memo, saved_at: new Date().toISOString(),
  }, { onConflict: "vendor_item_id,effective_from" });
  if (error) return { ok: false, message: missingRelation(error)
    ? "장부 서버에 판매비용 표가 없어요. Supabase SQL Editor에서 selling_costs.sql을 실행해 주세요."
    : "저장하지 못했어요. 다시 시도해 주세요." };
  revalidatePath("/costs");
  revalidatePath("/daily");
  return { ok: true, message: from === "2000-01-01" ? "모든 기간에 적용하도록 저장했어요." : `${from}부터 적용하도록 저장했어요.` };
}

export async function deleteCostRule(form: FormData): Promise<void> {
  const id = optionId(form.get("vendorItemId"));
  const from = day(form.get("from"));
  if (!id || !from) return;
  const db = await signedInClient();
  await db.from("option_cost_rules").delete().eq("vendor_item_id", id).eq("effective_from", from);
  revalidatePath("/costs");
  revalidatePath("/daily");
}
