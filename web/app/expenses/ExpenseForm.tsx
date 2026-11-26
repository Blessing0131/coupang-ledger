"use client";

import { useActionState, useEffect, useRef } from "react";
import { addExpense, type FormState } from "@/app/actions";

const CATEGORIES = ["광고비", "택배비", "포장재", "반품 배송비", "기타"];

export default function ExpenseForm({ defaultDate }: { defaultDate: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addExpense, null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={action} className="form">
      <div className="form-row">
        <label>
          날짜
          <input type="date" name="date" defaultValue={defaultDate} required />
        </label>
        <label>
          항목
          <select name="category" defaultValue="광고비" required>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        금액(원)
        <input name="amount" inputMode="numeric" pattern="[0-9,]*" placeholder="예: 50000" required />
      </label>
      <label>
        메모(선택)
        <input name="memo" maxLength={200} placeholder="예: 11월 1주 쿠팡 광고" />
      </label>
      <p className={state ? (state.ok ? "form-ok" : "form-error") : "sr-only"} role="status">
        {state?.message ?? ""}
      </p>
      <button type="submit" disabled={pending}>
        {pending ? "저장 중" : "비용 추가"}
      </button>
    </form>
  );
}
