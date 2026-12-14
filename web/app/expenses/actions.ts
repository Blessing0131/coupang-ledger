"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/app/actions";
import { josa } from "@/lib/daily-sales";
import { RECURRING_CATEGORIES } from "@/lib/expense-categories";
import { recurringConflict, type RecurringItem } from "@/lib/profit";
import { missingRelation } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const SETUP = "매달 나가는 돈 표가 아직 없어요. Supabase SQL Editor에서 recurring_expenses.sql을 한 번 실행해 주세요.";

function wholeWon(value: FormDataEntryValue | null): number | null {
  const text = String(value ?? "").replace(/[,\s원]/g, "");
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
}

const id = (form: FormData) => {
  const value = Number(form.get("id"));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** 매달 나가는 돈 추가·고치기(id가 있으면 고치기) */
export async function saveRecurring(_prev: FormState, form: FormData): Promise<FormState> {
  const category = String(form.get("category") ?? "").trim();
  const name = String(form.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  const amount = wholeWon(form.get("amount"));
  const start = String(form.get("start_month") ?? "");
  const endText = String(form.get("end_month") ?? "").trim();
  const dayText = String(form.get("day_of_month") ?? "").trim();
  const day = dayText ? Number(dayText) : null;
  const memo = String(form.get("memo") ?? "").trim().slice(0, 200) || null;
  if (!(RECURRING_CATEGORIES as readonly string[]).includes(category)) return { ok: false, message: "항목을 고르세요." };
  if (!name) return { ok: false, message: "이름을 넣어 주세요. 예: 자동차 보험, 사업자 대출" };
  if (amount === null || amount <= 0) return { ok: false, message: "금액을 숫자로 입력하세요. 예: 120000" };
  if (!MONTH.test(start)) return { ok: false, message: "시작하는 달을 고르세요." };
  if (endText && !MONTH.test(endText)) return { ok: false, message: "끝나는 달을 다시 골라 주세요." };
  if (endText && endText < start) return { ok: false, message: "끝나는 달이 시작하는 달보다 빨라요." };
  if (day !== null && !(Number.isInteger(day) && day >= 1 && day <= 31)) return { ok: false, message: "날짜는 1~31 사이로 넣어 주세요." };

  const row = { category, name, amount, start_month: start, end_month: endText || null, day_of_month: day, memo };
  const db = await signedInClient();
  const editing = id(form);
  // 같은 항목·같은 이름이 기간이 겹치게 두 개면 '이 달만 다른 금액'이 어느 것을 대신하는지 헷갈린다.
  const existing = await db.from("recurring_expenses").select("id,category,name,amount,start_month,end_month,day_of_month").eq("category", category);
  if (missingRelation(existing.error)) return { ok: false, message: SETUP };
  if (existing.error) return { ok: false, message: `저장하지 못했어요: ${existing.error.message}` };
  const conflict = recurringConflict((existing.data ?? []) as RecurringItem[], { ...row, id: editing ?? undefined });
  if (conflict) {
    return { ok: false, message: `같은 항목에 '${conflict.name}'${josa(conflict.name, "이/가")} 이미 있어요(기간이 겹쳐요). 이름을 다르게 하거나, 있는 항목의 금액을 고치거나 끝나는 달을 정해 주세요.` };
  }
  const { error } = editing
    ? await db.from("recurring_expenses").update({ ...row, updated_at: new Date().toISOString() }).eq("id", editing)
    : await db.from("recurring_expenses").insert(row);
  if (missingRelation(error)) return { ok: false, message: SETUP };
  if (error?.code === "23505") return { ok: false, message: `같은 항목에 '${name}'${josa(name, "이/가")} 이미 있어요. 이름을 다르게 하거나 있는 항목을 고쳐 주세요.` };
  if (error) return { ok: false, message: `저장하지 못했어요: ${error.message}` };
  revalidatePath("/", "layout");
  return { ok: true, message: `${name} 매달 ${amount.toLocaleString("ko-KR")}원을 ${editing ? "고쳤어요" : "등록했어요"}.` };
}

/** 그 달까지만 내고 그만두기(끝나는 달을 정함). 시작 전 달을 고르면 시작 달에 끝낸다. */
export async function stopRecurring(form: FormData): Promise<void> {
  const target = id(form);
  const month = String(form.get("month") ?? "");
  if (!target || !MONTH.test(month)) return;
  const db = await signedInClient();
  const { data } = await db.from("recurring_expenses").select("start_month").eq("id", target).maybeSingle();
  if (!data) return;
  const end = month < String(data.start_month) ? String(data.start_month) : month;
  await db.from("recurring_expenses").update({ end_month: end, updated_at: new Date().toISOString() }).eq("id", target);
  revalidatePath("/", "layout");
}

/** 다시 매달 넣기(끝나는 달 지우기) */
export async function resumeRecurring(form: FormData): Promise<void> {
  const target = id(form);
  if (!target) return;
  const db = await signedInClient();
  await db.from("recurring_expenses").update({ end_month: null, updated_at: new Date().toISOString() }).eq("id", target);
  revalidatePath("/", "layout");
}

export async function deleteRecurring(form: FormData): Promise<void> {
  const target = id(form);
  if (!target) return;
  const db = await signedInClient();
  await db.from("recurring_expenses").delete().eq("id", target);
  revalidatePath("/", "layout");
}

/**
 * 이 달만 다른 금액: 그 달에 매달 항목과 연결된 비용(recurring_id)을 넣는다. 그 달은 이 금액을 대신 쓴다.
 * 0원이면 '이번 달은 안 나감'(그 달 월 손익에서 빼지 않음). 그 달에 이미 연결된 비용이 있으면 금액만 바꾼다(두 번 빠지지 않게).
 */
export async function monthAmount(_prev: FormState, form: FormData): Promise<FormState> {
  const recurringId = id(form);
  const month = String(form.get("month") ?? "");
  // '이번 달은 안 나감' 버튼은 금액 칸 대신 zero=1 을 보낸다
  const amount = form.get("zero") === "1" ? 0 : wholeWon(form.get("amount"));
  if (!recurringId || !MONTH.test(month)) return { ok: false, message: "항목을 찾을 수 없어요." };
  if (amount === null) return { ok: false, message: "금액을 숫자로 입력하세요. 예: 118000 (그 달에 안 나가면 0)" };
  const db = await signedInClient();
  const item = await db.from("recurring_expenses").select("id,category,name,day_of_month").eq("id", recurringId).maybeSingle();
  if (item.error || !item.data) return { ok: false, message: "항목을 찾을 수 없어요." };
  const { category, name, day_of_month } = item.data as { category: string; name: string; day_of_month: number | null };
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Math.max(Number(day_of_month) || 1, 1), last);
  const lastDay = `${month}-${String(last).padStart(2, "0")}`;
  const linked = await db.from("expenses").select("id").eq("recurring_id", recurringId)
    .gte("expense_date", `${month}-01`).lte("expense_date", lastDay).order("id").limit(1);
  if (linked.error) return { ok: false, message: `저장하지 못했어요: ${linked.error.message}` };
  const { error } = linked.data?.length
    ? await db.from("expenses").update({ amount }).eq("id", (linked.data[0] as { id: number }).id)
    : await db.from("expenses").insert({ expense_date: `${month}-${String(day).padStart(2, "0")}`, category, amount, memo: name, recurring_id: recurringId });
  if (error) return { ok: false, message: `저장하지 못했어요: ${error.message}` };
  revalidatePath("/", "layout");
  const label = `${Number(month.slice(5))}월 ${name}${josa(name, "은/는")}`;
  return { ok: true, message: amount === 0 ? `${label} 안 나가는 것으로 계산해요(0원).` : `${label} ${amount.toLocaleString("ko-KR")}원으로 계산해요.` };
}
