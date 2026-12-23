export type ExpenseInput = {
  expense_date: string;
  category: string;
  amount: number;
  memo: string | null;
  monthOnly?: boolean;
};

export type ExpenseEntry = ExpenseInput & { id: string | number };

export const PARCEL_BILL = "택배비";
export const EXPENSE_CATEGORIES = [
  "월세", PARCEL_BILL, "추가 배송비", "자재비", "포장재", "통신비", "구독료", "대출이자", "반품 배송비", "기타", "광고비",
] as const;
