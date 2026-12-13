import { redirect } from "next/navigation";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** 첫 화면은 일별 판매·광고 장부다. 정산 화면은 '개발 중' 메뉴(/lab)로 옮겼다. */
export default async function HomePage({ searchParams }: Props) {
  const month = (await searchParams).month;
  redirect(typeof month === "string" && /^\d{4}-\d{2}$/.test(month) ? `/daily?month=${month}` : "/daily");
}
