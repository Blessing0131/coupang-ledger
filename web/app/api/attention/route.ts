import { unstable_rethrow } from "next/navigation";
import { supabaseEnabled } from "@/lib/data";
import { loadAttention } from "@/lib/supabase/attention";

export const dynamic = "force-dynamic";

/**
 * '확인할 일' 알림. 화면(일별·월 손익)과 따로 읽는다.
 * Cloudflare 무료 요금제는 요청 한 번에 바깥 호출(Supabase 조회)을 50번까지만 허용하는데,
 * 알림 확인만 30번쯤 조회하므로 화면 요청에 같이 넣으면 한도를 넘는다.
 */
export async function GET() {
  if (!supabaseEnabled()) return Response.json([]);
  try {
    return Response.json(await loadAttention(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    unstable_rethrow(error); // 로그인 이동 등 Next 내부 신호는 그대로 넘긴다
    console.error("확인할 일을 읽지 못함", error);
    return Response.json([], { status: 500 });
  }
}
