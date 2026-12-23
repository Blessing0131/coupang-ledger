// PC 장부에서 읽는 자료 형식과 계산 결과를 별도로 관리합니다.
export type Channel = "domestic" | "growth";
export type RawCost = { vendor_item_id: string; unit_cost: number; effective_from: string };
export type OrderChannel = "seller" | "growth";
export type ProductReportSource = "wing_products" | "wing_seller" | "wing_growth";
export type DailyReportSource = ProductReportSource | "wing_summary" | "ads_growth" | "ads_archive" | "ads_archive_month";
export type ReportSaleItem = { vendorItemId: string; name: string; productName?: string; channel?: OrderChannel; amount: number; quantity: number };
export type DailyOrderPreviews = Record<string, Partial<Record<OrderChannel, ReportSaleItem[]>>>;
export type RawDailyReport = {
  report_date: string;
  source: DailyReportSource;
  amount: number;
  quantity: number | null;
  sales_items?: ReportSaleItem[] | null;
  saved_at?: string;
};
export type DailyMarginItem = {
  vendorItemId: string;
  name: string;
  ordered: number;
  sold: number;
  refunded: number;
};

export type DailyMargin = {
  date: string;
  ordered: number;
  sold: number;
  refunded: number;
  settlement: number;
  hasSettlements: boolean;
  cost: number | null;
  wingSales: number | null;
  wingQuantity: number | null;
  wingItems?: ReportSaleItem[];
  wingSource?: "wing_products" | "wing_summary";
  wingSavedAt?: string;
  wingByChannel?: Partial<Record<OrderChannel, RawDailyReport>>;
  reconciledSales?: { source: "orders" | "settlements"; items: ReportSaleItem[] };
  workbookMarginArchive?: { revenue: number; margin: number };
  advertisingSpend: number | null;
  advertisingSource?: "ads_growth" | "ads_archive";
  otherCosts: number;
  margin: number | null;
  items: DailyMarginItem[];
};
