"use client";

import { useActionState } from "react";
import { signIn, type FormState } from "@/app/actions";

export default function LoginForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(signIn, null);
  return (
    <form action={action} className="form">
      <label>
        이메일
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <label>
        비밀번호
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {state && !state.ok && (
        <p className="form-error" role="alert">
          {state.message}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "로그인 중" : "로그인"}
      </button>
    </form>
  );
}
