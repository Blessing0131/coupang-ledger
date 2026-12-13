"use client";

import { useActionState, useEffect, useRef } from "react";
import type { FormState } from "@/app/actions";
import { categoryLabel, RECURRING_CATEGORIES } from "@/lib/expense-categories";
import { monthAmount, saveRecurring } from "./actions";

export type RecurringValues = {
  id?: number; category: string; name: string; amount: number | null; start_month: string;
  end_month: string | null; day_of_month: number | null; memo: string | null;
};

function Status({ state }: { state: FormState }) {
  return <p className={state ? (state.ok ? "form-ok" : "form-error") : "sr-only"} role="status">{state?.message ?? ""}</p>;
}

/** 매달 나가는 돈 등록·고치기 */
export function RecurringForm({ values }: { values: RecurringValues }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveRecurring, null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && !values.id) formRef.current?.reset();
  }, [state, values.id]);
  return (
    <form ref={formRef} action={action} className="form">
      {values.id && <input type="hidden" name="id" value={values.id} />}
      <div className="form-row">
        <label>
          항목
          <select name="category" defaultValue={values.category} required>
            {RECURRING_CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
          </select>
        </label>
        <label>
          이름
          <input name="name" defaultValue={values.name} maxLength={100} placeholder="예: 자동차 보험" required />
        </label>
      </div>
      <div className="form-row">
        <label>
          매달 금액(원)
          <input name="amount" inputMode="numeric" pattern="[0-9,]*" defaultValue={values.amount ?? ""} placeholder="예: 120000" required />
        </label>
        <label>
          매달 며칠(선택)
          <input name="day_of_month" type="number" min={1} max={31} defaultValue={values.day_of_month ?? ""} placeholder="예: 25" />
        </label>
      </div>
      <div className="form-row">
        <label>
          시작하는 달
          <input name="start_month" type="month" defaultValue={values.start_month} required />
        </label>
        <label>
          끝나는 달(없으면 비워 두기)
          <input name="end_month" type="month" defaultValue={values.end_month ?? ""} />
        </label>
      </div>
      <label>
        메모(선택)
        <input name="memo" maxLength={200} defaultValue={values.memo ?? ""} placeholder="예: 매달 25일 자동이체" />
      </label>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "저장 중" : values.id ? "고친 내용 저장" : "매달 나가는 돈 등록"}</button>
    </form>
  );
}

/** 이번 달만 다른 금액(같은 항목·같은 이름의 비용을 그 달에 넣는다) */
export function MonthAmountForm({ category, name, month, dayOfMonth }: { category: string; name: string; month: string; dayOfMonth: number | null }) {
  const [state, action, pending] = useActionState<FormState, FormData>(monthAmount, null);
  return (
    <form action={action} className="form month-amount-form">
      <input type="hidden" name="category" value={category} />
      <input type="hidden" name="name" value={name} />
      <input type="hidden" name="month" value={month} />
      <input type="hidden" name="day_of_month" value={dayOfMonth ?? 1} />
      <label>
        {Number(month.slice(5))}월만 다른 금액(원)
        <input name="amount" inputMode="numeric" pattern="[0-9,]*" placeholder="예: 118000" required />
      </label>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "저장 중" : "이 달만 이 금액으로"}</button>
    </form>
  );
}
