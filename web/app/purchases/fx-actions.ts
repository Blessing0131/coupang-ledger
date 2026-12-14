"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/app/actions";
import { missingRelation, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

function isoDay(value: FormDataEntryValue | null) {
  const text = String(value ?? "");
  const parsed = new Date(text + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

/** 그날 환율을 직접 입력한 값으로 고정한다. 수집기는 시장 환율 줄만 바꾸므로 이 값은 지워지지 않는다. */
export async function saveFxOverride(_prev: FormState, form: FormData): Promise<FormState> {
  const day = isoDay(form.get("day"));
  const text = String(form.get("rate") ?? "").replace(/[,\s원]/g, "");
  const rate = Number(text);
  if (!day) return { ok: false, message: "날짜를 고르세요." };
  if (day > todayKst()) return { ok: false, message: "오늘까지의 환율만 넣을 수 있어요." };
  if (!/^\d{1,6}(\.\d{1,4})?$/.test(text) || !(rate > 0)) return { ok: false, message: "환율을 숫자로 넣어 주세요. 예: 195.32" };
  const memo = String(form.get("memo") ?? "").trim().slice(0, 200) || null;
  const db = await signedInClient();
  const { error } = await db.from("fx_daily").upsert(
    { day, source: "manual", krw_per_cny: text, memo, provider: null, saved_at: new Date().toISOString() },
    { onConflict: "day,source" });
  if (error) return { ok: false, message: missingRelation(error)
    ? "Supabase SQL Editor에서 cost_basis.sql을 먼저 실행해 주세요."
    : "저장하지 못했어요. 다시 시도해 주세요." };
  revalidatePath("/purchases");
  revalidatePath("/costs");
  revalidatePath("/daily");
  return { ok: true, message: `${day} 환율을 ${rate}원으로 고정했어요.` };
}

export async function deleteFxOverride(form: FormData): Promise<void> {
  const day = isoDay(form.get("day"));
  if (!day) return;
  const db = await signedInClient();
  await db.from("fx_daily").delete().eq("day", day).eq("source", "manual");
  revalidatePath("/purchases");
  revalidatePath("/costs");
  revalidatePath("/daily");
}
