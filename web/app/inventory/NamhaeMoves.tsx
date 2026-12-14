"use client";

import { useActionState, useRef, useState } from "react";
import type { FormState } from "@/app/actions";
import type { MoveSuggestion, StatusRule } from "@/lib/namhae-stock";
import { LOCATION_NAMES } from "@/lib/stock";
import { applyNamhaeMove, deleteNamhaeRule, saveNamhaeRule } from "./namhae-actions";

/** '로/으로': 받침이 없거나 ㄹ 받침이면 '로'. */
export function withRo(word: string) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const final = code >= 0 && code < 11172 ? code % 28 : 0;
  return `${word}${final === 0 || final === 8 ? "로" : "으로"}`;
}

/** 제안 목록. 옮기면 화면이 새로 그려져 그 제안이 빠지므로 결과는 목록 위에 남겨 보여 준다. */
export function NamhaeMoveList({ moves, names }: { moves: MoveSuggestion[]; names: Record<string, string> }) {
  const [done, setDone] = useState<string | null>(null);
  return <>
    {done && <p role="status" className="form-ok namhae-saved">{done}</p>}
    {moves.length === 0 ? <p className="panel-note">지금은 옮길 재고가 없어요.</p>
      : <ul className="namhae-moves">{moves.map((move) => <NamhaeMoveCard key={move.id} move={move}
        productName={names[move.sku] ?? move.sku} onDone={setDone} />)}</ul>}
  </>;
}

/** 제안 하나: "중국 창고 → 운송 중으로 옮길까요? (남해 상태: 출고완료)". 누를 때만 옮긴다. */
function NamhaeMoveCard({ move, productName, onDone }: { move: MoveSuggestion; productName: string; onDone: (message: string) => void }) {
  const requestId = useRef<string | null>(null);
  const [state, action, pending] = useActionState<FormState, FormData>(async (previous, form) => {
    try {
      requestId.current ??= crypto.randomUUID();
      form.set("request_id", requestId.current);
      const result = await applyNamhaeMove(previous, form);
      if (result?.ok) {
        requestId.current = null;
        onDone(`${productName}: ${result.message}`);
      }
      return result;
    } catch {
      return { ok: false, message: "응답을 받지 못했어요. 다시 눌러 주세요." };
    }
  }, null);
  const arrival = move.choices.length > 1;
  return <li className="namhae-move">
    <p><strong>{productName}</strong> · {move.quantity}개 · 매입 {move.purchasedOn} · 남해운송 {move.orderNo}</p>
    <p>{arrival
      ? <>{LOCATION_NAMES[move.from]} → 국내 도착으로 옮길까요? (남해 상태: {move.status})</>
      : <>{LOCATION_NAMES[move.from]} → {withRo(LOCATION_NAMES[move.to])} 옮길까요? (남해 상태: {move.status})</>}
      {move.guessed && <span className="namhae-guess"> · 추정 규칙</span>}</p>
    {state?.ok ? <p role="status" className="form-ok">{state.message}</p> : <form action={action} className="namhae-move-actions">
      <input type="hidden" name="lot" value={move.lotId} />
      <input type="hidden" name="from" value={move.from} />
      <input type="hidden" name="quantity" value={move.quantity} />
      <input type="hidden" name="status" value={move.status} />
      {move.choices.map((to, i) => <button key={to} type="submit" name="to" value={to} disabled={pending}
        className={i === 0 ? undefined : "secondary-button"}>
        {pending ? "옮기는 중…" : arrival ? `${to === "growth" ? "로켓그로스" : "국내 창고"}로 옮기기` : "옮기기"}
      </button>)}
      {state && !state.ok && <p role="status" className="form-error">{state.message}</p>}
    </form>}
  </li>;
}

const RULE_CHOICES = [["", "옮기지 않음"], ["ordered", "주문 완료"], ["china", "중국 창고"], ["transit", "운송 중"],
  ["domestic", "국내 도착(고름)"], ["growth", "로켓그로스"]] as const;

/** 남해운송 상태 → 재고 위치 규칙 한 줄(고치기·지우기) 또는 새 규칙. */
export function NamhaeRuleRow({ rule, status }: { rule?: StatusRule; status?: string }) {
  const [state, action, pending] = useActionState(saveNamhaeRule, null);
  return <li>
    <form action={action} className="namhae-rule">
      {rule ? <><input type="hidden" name="status_text" value={rule.status_text} />
        <span>{rule.status_text}{rule.guessed && <span className="namhae-guess"> 추정</span>}</span></>
        : <input name="status_text" defaultValue={status} placeholder="남해운송 상태 (예: 출고완료)" maxLength={50} required aria-label="남해운송 상태" />}
      <select name="location" defaultValue={rule?.location ?? ""} aria-label={`${rule?.status_text ?? status ?? "새 상태"} 재고 위치`}>
        {RULE_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="submit" disabled={pending}>{rule ? "저장" : "더하기"}</button>
    </form>
    {rule && <form action={deleteNamhaeRule}><input type="hidden" name="status_text" value={rule.status_text} />
      <button type="submit" className="link-button" aria-label={`${rule.status_text} 규칙 지우기`}>지우기</button></form>}
    {state && <p role="status" className={state.ok ? "form-ok" : "form-error"}>{state.message}</p>}
  </li>;
}
