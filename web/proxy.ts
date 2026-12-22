import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { dailyTarget } from "./lib/pc-viewer";
import { supabaseEnv } from "./lib/supabase/env";

/** 모든 요청 앞에서 로그인 세션을 갱신하고, 로그인하지 않았으면 로그인 화면으로 보낸다. */
export async function proxy(request: NextRequest) {
  if (process.env.LEDGER_DEMO === "1") return NextResponse.next({ request }); // 개발자 검토 모드: 데모 사용자로 항상 로그인
  const { url: URL_, key: KEY } = supabaseEnv();
  if (!URL_ || !KEY) return NextResponse.next({ request }); // 파일 모드: 로그인 없음

  if (process.env.PC_LEDGER_VIEWER && request.method === "GET" && request.nextUrl.pathname === "/daily") {
    const path = dailyTarget(request.nextUrl.searchParams);
    if (path) return NextResponse.redirect(new URL(path, request.url));
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(URL_, KEY, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // createServerClient 와 getUser 사이에 다른 코드를 넣지 않는다(세션이 풀릴 수 있음).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && !request.nextUrl.pathname.startsWith("/login")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = request.nextUrl.pathname === "/pc-ledger/index.html" ? "?pc=1" : "";
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
