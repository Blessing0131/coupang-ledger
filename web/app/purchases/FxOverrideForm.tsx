"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { StockField } from "@/components/StockForm";
import { saveFxOverride } from "./fx-actions";

/** 일별 환율 직접 입력(그날 환율을 이 값으로 고정). */
export default function FxOverrideForm({ today, suggested }: { today: string; suggested: number | null }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveFxOverride, null);
  return (
    <form action={action} className="stock-form">
      <div className="stock-grid">
        <StockField label="날짜"><input type="date" name="day" defaultValue={today} max={today} required /></StockField>
        <StockField label="환율 (원/위안)">
          <input name="rate" inputMode="decimal" defaultValue={suggested ?? ""} placeholder="예: 195.32" required />
        </StockField>
        <StockField label="메모 (선택)"><input name="memo" maxLength={200} placeholder="예: 은행 송금 환율" /></StockField>
      </div>
      <div className="stock-submit">
        <button type="submit" disabled={pending}>{pending ? "저장 중…" : "이 날 환율 고정"}</button>
        {state && <p role="status" className={state.ok ? "form-ok" : "form-error"}>{state.message}</p>}
      </div>
    </form>
  );
}
