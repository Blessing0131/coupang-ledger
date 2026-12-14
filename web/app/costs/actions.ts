"use server";

import { revalidatePath } from "next/cache";
import { signedInClient } from "@/lib/supabase/server";
import { ALL_PERIODS, bulkCostRows, bulkRuleRows, parseBulkCosts, type UnitCostRow } from "@/lib/bulk-costs";
import type { CostRule } from "@/lib/selling-costs";
import { fetchAll, missingRelation, todayKst } from "@/lib/supabase/read";
import { knownOptionIds } from "@/lib/supabase/selling-costs";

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
  if (logistics === undefined) return { ok: false, message: "개당 배송·물류비는 원 단위 숫자로 입력하세요. 예: 2600" };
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

export type BulkState = { ok: boolean; message: string } | null;

/** 붙여넣기 일괄 입력 저장. 화면의 미리보기와 같은 규칙으로 서버에서 다시 검사한다. */
export async function saveBulkCosts(_prev: BulkState, form: FormData): Promise<BulkState> {
  const text = String(form.get("text") ?? "");
  const from = form.get("scope") === "all" ? ALL_PERIODS : day(form.get("from"));
  const vatExcluded = form.get("vatExcluded") === "on";
  if (!text.trim()) return { ok: false, message: "엑셀에서 복사한 줄을 붙여 넣어 주세요." };
  if (text.length > 200_000) return { ok: false, message: "한 번에 500줄까지 넣을 수 있어요. 나눠서 넣어 주세요." };
  if (!from) return { ok: false, message: "적용 시작일을 고르세요." };

  const db = await signedInClient();
  const { rows, tooMany } = parseBulkCosts(text, await knownOptionIds(db));
  if (tooMany) return { ok: false, message: "한 번에 500줄까지 넣을 수 있어요. 나눠서 넣어 주세요." };
  const found = rows.filter((r) => r.status === "found");
  if (!found.length) return { ok: false, message: "저장할 수 있는 줄이 없어요. 표의 '모르는 옵션'·'값 오류'를 확인해 주세요." };

  let rules: CostRule[];
  let costs: UnitCostRow[];
  try {
    [rules, costs] = await Promise.all([
      fetchAll<CostRule>((a, b) => db.from("option_cost_rules")
        .select("vendor_item_id,effective_from,fee_pct,logistics_won,packing_won,vat_excluded,memo")
        .order("vendor_item_id").order("effective_from").range(a, b)),
      fetchAll<UnitCostRow>((a, b) => db.from("product_costs").select("vendor_item_id,unit_cost,effective_from")
        .order("vendor_item_id").order("effective_from").range(a, b)),
    ]);
  } catch (error) {
    return { ok: false, message: missingRelation(error)
      ? "장부 서버에 판매비용 표가 없어요. Supabase SQL Editor에서 selling_costs.sql을 실행해 주세요."
      : "저장하지 못했어요. 다시 시도해 주세요." };
  }
  const today = todayKst();
  const savedAt = new Date().toISOString();
  const ruleRows = found.flatMap((r) => bulkRuleRows(r, rules, from, vatExcluded, today)).map((r) => ({ ...r, saved_at: savedAt }));
  const costRows = found.flatMap((r) => bulkCostRows(r, costs, from));
  const ruleOptions = new Set(ruleRows.map((r) => r.vendor_item_id)).size;
  const costOptions = new Set(costRows.map((r) => r.vendor_item_id)).size;
  const later = ruleRows.filter((r) => r.effective_from !== from).length + costRows.filter((r) => r.effective_from !== from).length;

  if (ruleRows.length) {
    const { error } = await db.from("option_cost_rules").upsert(ruleRows, { onConflict: "vendor_item_id,effective_from" });
    if (error) return { ok: false, message: "판매비용을 저장하지 못했어요. 다시 시도해 주세요." };
  }
  if (costRows.length) {
    const { error } = await db.from("product_costs").upsert(costRows, { onConflict: "vendor_item_id,effective_from" });
    if (error) return { ok: false, message: `판매비용 ${ruleOptions}개는 저장했지만 원가를 저장하지 못했어요. 같은 내용으로 다시 눌러 주세요.` };
  }
  revalidatePath("/costs");
  revalidatePath("/daily");
  const skipped = rows.length - found.length;
  return {
    ok: true,
    message: `${found.length}개 옵션을 ${from === ALL_PERIODS ? "모든 기간" : `${from}부터`}에 적용했어요 `
      + `(판매비용 ${ruleOptions}개, 원가 ${costOptions}개).`
      + (later ? ` 이후 기록 ${later}개도 같은 값으로 바꿨어요.` : "")
      + (skipped ? ` 모르는 옵션·값 오류 ${skipped}줄은 건너뛰었어요.` : ""),
  };
}
