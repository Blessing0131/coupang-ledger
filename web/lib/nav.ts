/**
 * 하단 메뉴와 '더보기' 화면 목록.
 * 정산·지급 화면은 사용자 요청으로 메인 메뉴에서 뺐다. 더보기 → 개발 중(/lab)에서 들어간다.
 * 휴대폰에서 누르기 쉽게 탭은 다섯 개까지. 나머지 화면은 '더보기'(/more)에 모으고, 그 화면에 있을 때 '더보기' 탭이 켜진다.
 * 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */
export const TABS = [
  { href: "/daily", label: "일별", month: true },
  { href: "/monthly", label: "월 손익", month: true },
  { href: "/products", label: "상품별", month: false },
  { href: "/costs", label: "판매비용", month: false },
  { href: "/more", label: "더보기", month: false },
] as const;

/** 더보기 화면의 목록. 이 주소 아래에 있으면 '더보기' 탭을 켠다. */
export const MORE_ITEMS = [
  { href: "/purchases", title: "매입·환율", text: "매입 등록, 실제 결제 환율, 원가 확정, 일별·주간 환율" },
  { href: "/inventory", title: "재고", text: "상품 등록, 입고·이동·출고·반품, 옵션 연결과 등급" },
  { href: "/expenses", title: "비용 입력", text: "보험료·대출이자·외부 광고비 등 비용과 매달 나가는 돈" },
  { href: "/status", title: "수집 상태", text: "PC 프로그램이 쿠팡 자료를 언제 가져왔는지, 키 만료일" },
  { href: "/lab", title: "개발 중 메뉴", text: "정산 요약·정산 기준 상품별 이익·지급 등 아직 다듬는 화면" },
] as const;

const MORE_PATHS = ["/more", ...MORE_ITEMS.map((item) => item.href)];

/** 지금 주소에서 켜질 하단 탭 주소. 없으면 null */
export function activeTab(pathname: string): string | null {
  const inside = (base: string) => pathname === base || pathname.startsWith(base + "/");
  if (MORE_PATHS.some(inside)) return "/more";
  return TABS.find((tab) => inside(tab.href))?.href ?? null;
}
