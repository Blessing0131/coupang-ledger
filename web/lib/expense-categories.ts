/**
 * 비용 입력·매달 나가는 돈의 항목. 화면(브라우저)에서도 쓰므로 계산 파일과 따로 둔다.
 * 다른 파일을 가져오지 않는다.
 */
/** 예전에 쿠팡 광고비를 손으로 넣던 항목. 광고센터 보고서 광고비가 있는 달에는 빼지 않는다. */
export const LEGACY_AD_CATEGORY = "광고비";
export const EXTERNAL_AD_CATEGORY = "외부 광고비";
/** 영수증의 고정지출 순서. 여기에 없는 예전 항목은 뒤에 붙는다. */
export const FIXED_CATEGORIES = ["보험료", "대출이자", "택배비", "포장재", "반품 배송비", "기타"] as const;
/** 비용 입력 화면의 항목 순서 */
export const EXPENSE_CATEGORIES = ["보험료", "대출이자", EXTERNAL_AD_CATEGORY, "택배비", "포장재", "반품 배송비", "기타", LEGACY_AD_CATEGORY] as const;
/** 매달 나가는 돈으로 등록할 수 있는 항목(쿠팡 광고비는 광고센터 보고서로 들어오므로 뺀다) */
export const RECURRING_CATEGORIES = EXPENSE_CATEGORIES.filter((c) => c !== LEGACY_AD_CATEGORY);
export const CATEGORY_LABELS: Record<string, string> = {
  [LEGACY_AD_CATEGORY]: "쿠팡 광고비(직접 입력)",
  [EXTERNAL_AD_CATEGORY]: "외부 광고비(네이버·인스타 등)",
};
export const categoryLabel = (category: string) => CATEGORY_LABELS[category] ?? category;
