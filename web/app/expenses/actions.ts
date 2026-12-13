"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/app/actions";
import { RECURRING_CATEGORIES } from "@/lib/expense-categories";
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
  const { error } = editing
    ? await db.from("recurring_expenses").update({ ...row, updated_at: new Date().toISOString() }).eq("id", editing)
    : await db.from("recurring_expenses").insert(row);
  if (missingRelation(error)) return { ok: false, message: SETUP };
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

/** 이번 달만 다른 금액: 같은 항목·같은 이름으로 비용을 넣으면 그 달은 그 금액을 쓴다. */
export async function monthAmount(_prev: FormState, form: FormData): Promise<FormState> {
  const category = String(form.get("category") ?? "").trim();
  const name = String(form.get("name") ?? "").trim().slice(0, 200);
  const month = String(form.get("month") ?? "");
  const amount = wholeWon(form.get("amount"));
  const dayText = String(form.get("day_of_month") ?? "");
  if (!(RECURRING_CATEGORIES as readonly string[]).includes(category) || !name || !MONTH.test(month)) return { ok: false, message: "항목을 찾을 수 없어요." };
  if (amount === null || amount <= 0) return { ok: false, message: "금액을 숫자로 입력하세요. 예: 118000" };
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Math.max(Number(dayText) || 1, 1), last);
  const db = await signedInClient();
  const { error } = await db.from("expenses").insert({ expense_date: `${month}-${String(day).padStart(2, "0")}`, category, amount, memo: name });
  if (error) return { ok: false, message: `저장하지 못했어요: ${error.message}` };
  revalidatePath("/", "layout");
  return { ok: true, message: `${Number(month.slice(5))}월 ${name}은(는) ${amount.toLocaleString("ko-KR")}원으로 계산해요.` };
}
