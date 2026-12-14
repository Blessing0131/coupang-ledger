import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { demoMode, demoRuntime } from "../demo";
import { supabaseEnabled, supabaseEnv } from "./env";

export { supabaseEnabled };

function serverClient(cookieStore: Awaited<ReturnType<typeof cookies>>) {
  const { url, key } = supabaseEnv();
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // 서버 컴포넌트에서는 쿠키를 쓸 수 없다. 세션 갱신은 proxy.ts 가 맡는다.
        }
      },
    },
  });
}

export async function createClient() {
  // 개발자 검토 모드: 메모리 안의 Postgres에 실제 SQL을 올린 가짜 Supabase(데모 사용자로 로그인된 상태)
  if (demoMode()) return (await (await demoRuntime()).demoClient()) as unknown as ReturnType<typeof serverClient>;
  return serverClient(await cookies());
}

/** 서버 액션과 비공개 페이지에서 로그인 세션을 확인한다. */
export async function signedInClient() {
  if (!supabaseEnabled()) throw new Error("Supabase가 연결되지 않아 저장할 수 없어요.");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return supabase;
}
