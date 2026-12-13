"use client";

import { useActionState, useState } from "react";
import { saveCostRule, type RuleState } from "./actions";

type Props = {
  vendorItemId: string;
  today: string;
  hasRules: boolean;
  coupangFeePct: number | null;
  current: { feePct: number | null; manualFee: boolean; logisticsWon: number | null; packingWon: number; vatExcluded: boolean };
  growth: boolean;
};

/** 옵션 판매비용 입력. 처음이면 '모든 기간', 값이 바뀐 거면 '이날부터'. */
export default function CostRuleForm({ vendorItemId, today, hasRules, coupangFeePct, current, growth }: Props) {
  const [state, action, pending] = useActionState<RuleState, FormData>(saveCostRule, null);
  const [scope, setScope] = useState(hasRules ? "from" : "all");
  const msg = `rule-msg-${vendorItemId}`;
  return (
    <form action={action} className="entry-form cost-rule-form">
      <input type="hidden" name="vendorItemId" value={vendorItemId} />
      <label>
        판매수수료율 (%, 부가세 별도)
        <input name="feePct" inputMode="decimal" defaultValue={current.manualFee ? current.feePct ?? "" : ""}
          placeholder={coupangFeePct === null ? "예: 10.8" : `비워 두면 쿠팡 값 ${coupangFeePct}%`} />
      </label>
      <label>
        개당 배송·물류비 (원)
        <input name="logistics" inputMode="numeric" defaultValue={current.logisticsWon ?? ""}
          placeholder={growth ? "예: 2600" : "예: 3000"} aria-describedby={`logistics-hint-${vendorItemId}`} />
        <small id={`logistics-hint-${vendorItemId}`}>로켓그로스는 입출고비+배송비, 판매자배송은 택배비</small>
      </label>
      <label>
        개당 포장비 (원)
        <input name="packing" inputMode="numeric" defaultValue={current.packingWon || ""} placeholder="없으면 비워 두기" />
      </label>
      <label className="check-label">
        <input type="checkbox" name="vatExcluded" defaultChecked={hasRules ? current.vatExcluded : growth} />
        위 배송·물류비는 부가세 별도 금액이에요 (쿠팡 Wing 비용 표기는 보통 부가세 별도)
      </label>
      <label>
        메모
        <input name="memo" maxLength={200} placeholder="예: Wing 비용 계산기 12/13 확인, 등급 상" />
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
        {scope === "from" && <input type="date" name="from" defaultValue={today} required />}
      </fieldset>
      <button className="btn" type="submit" disabled={pending} aria-describedby={msg}>
        {pending ? "저장 중…" : "판매비용 저장"}
      </button>
      <p id={msg} className={state ? (state.ok ? "form-ok" : "form-error") : "sr-only"} role="status">{state?.message ?? ""}</p>
    </form>
  );
}
