import { demoMode, demoRuntime } from "@/lib/demo";

export const dynamic = "force-dynamic";

const KINDS = ["wing_products", "wing_seller", "wing_growth", "ads_daily", "ads_report", "rg_fee", "rg_logistics", "namhae_excel"] as const;

/** 개발자 검토 모드의 샘플 업로드 파일. ?kind=wing_products&day=2026-12-12 */
export async function GET(request: Request) {
  if (!demoMode()) return new Response("개발자 검토 모드에서만 쓸 수 있어요.", { status: 404 });
  const params = new URL(request.url).searchParams;
  const kind = KINDS.find((k) => k === params.get("kind"));
  if (!kind) return new Response("파일 종류를 확인해 주세요.", { status: 400 });
  const file = await (await demoRuntime()).demoSample(kind, params.get("day") ?? undefined);
  if (!file) return new Response("날짜를 확인해 주세요.", { status: 400 });
  const ascii = file.fileName.replace(/[^\w.-]+/g, "_");
  return new Response(file.body as BodyInit, {
    headers: {
      "content-type": file.contentType,
      "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "cache-control": "no-store",
    },
  });
}
