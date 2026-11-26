"use client";

import { useActionState, useState } from "react";
import { saveCost, type FormState } from "@/app/actions";

type Props = { vendorItemId: string; unitCost: number | null; today: string; monthStart: string };

/** 상품 원가 입력. 처음 입력이면 '처음부터', 매입가가 바뀐 거면 '이날부터'를 고른다. */
export default function CostForm({ vendorItemId, unitCost, today, monthStart }: Props) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveCost, null);
  const [scope, setScope] = useState(unitCost === null ? "all" : "from");
  const [open, setOpen] = useState(unitCost === null);

  if (!open) {
    return (
      <button type="button" className="link-button" onClick={() => setOpen(true)}>
        원가 바꾸기
      </button>
    );
  }

  return (
    <form action={action} className="cost-form">
      <input type="hidden" name="vendorItemId" value={vendorItemId} />
      <label className="cost-input">
        <span>개당 원가</span>
        <input
          name="unitCost"
          inputMode="numeric"
          pattern="[0-9,]*"
          defaultValue={unitCost ?? ""}
          placeholder="예: 7200"
          required
          aria-describedby={`cost-msg-${vendorItemId}`}
        />
        <span>원</span>
      </label>
      <fieldset className="cost-scope">
        <legend>적용</legend>
        <label>
          <input type="radio" name="scope" value="all" checked={scope === "all"} onChange={() => setScope("all")} />
          모든 기간
        </label>
        <label>
          <input type="radio" name="scope" value="from" checked={scope === "from"} onChange={() => setScope("from")} />
          이날부터
        </label>
        {scope === "from" && <input type="date" name="from" defaultValue={unitCost === null ? monthStart : today} required />}
      </fieldset>
      <button type="submit" disabled={pending}>
        {pending ? "저장 중" : "원가 저장"}
      </button>
      <p id={`cost-msg-${vendorItemId}`} className={state ? (state.ok ? "form-ok" : "form-error") : "sr-only"} role="status">
        {state?.message ?? ""}
      </p>
    </form>
  );
}
