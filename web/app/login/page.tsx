import { pcMonth } from "@/lib/pc-viewer";
import { redirect } from "next/navigation";
import { demoMode } from "@/lib/demo";
import { supabaseEnabled } from "@/lib/supabase/server";
import LoginForm from "./LoginForm";

// Supabase 설정을 요청 때마다 읽어야 하므로 미리 만들어 두지 않는다
export const dynamic = "force-dynamic";

export const metadata = { title: "로그인 · 쿠팡 장부" };

export default async function LoginPage({searchParams}: {searchParams: Promise<{pc?: string; month?: string}>}) {
  if (!supabaseEnabled() || demoMode()) redirect("/daily");
  return (
    <main className="login">
      <div className="login-mark" aria-hidden>
        <svg viewBox="0 0 64 64" width="48" height="48">
          <rect width="64" height="64" rx="14" fill="#17233B" />
          <path d="M18 14h28v32l-4.7 4-4.6-4-4.7 4-4.7-4-4.6 4-4.7-4z" fill="#fff" />
          <path d="M23 24h18M23 31h18M23 38h11" stroke="#13805A" strokeWidth="3.5" strokeLinecap="round" />
        </svg>
      </div>
      <h1>쿠팡 장부</h1>
      <p className="login-sub">판매자 계정으로 로그인하세요.</p>
      <LoginForm pc={(await searchParams).pc==="1"} month={pcMonth((await searchParams).month)} />
    </main>
  );
}
