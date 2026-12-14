"use client";

import { useState } from "react";

/**
 * 지우기 버튼을 두 번 확인한다(브라우저 확인 창 없이 화면 안에서): [지우기] → "정말 지울까요? [지우기] [취소]".
 * action 은 서버 액션(form action), fields 는 함께 보낼 숨은 값.
 */
export default function ConfirmDelete({ action, fields, label = "지우기", what }: {
  action: (form: FormData) => void | Promise<void>;
  fields: Record<string, string | number>;
  label?: string;
  /** 무엇을 지우는지(화면 읽기 프로그램용), 예: "자동차 보험 매달 나가는 돈" */
  what: string;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return <button type="button" className="link-button danger" onClick={() => setAsking(true)} aria-label={`${what} ${label}`}>{label}</button>;
  }
  return (
    <form action={action} className="confirm-delete" role="group" aria-label={`${what} 지우기 확인`}>
      {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <span>정말 지울까요?</span>
      <button type="submit" className="confirm-delete-yes" autoFocus>지우기</button>
      <button type="button" className="confirm-delete-no" onClick={() => setAsking(false)}>취소</button>
    </form>
  );
}
