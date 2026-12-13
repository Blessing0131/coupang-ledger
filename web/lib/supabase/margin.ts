import type { MarginData } from "@/lib/margin-context";
import { loadCostBasis } from "@/lib/supabase/cost-basis";
import { fetchAll, fetchAllIfExists } from "@/lib/supabase/read";
import { loadCostRules } from "@/lib/supabase/selling-costs";
import type { signedInClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof signedInClient>>;

/**
 * 일별 장부 마진 계산 자료를 화면마다 한 번 읽는다(줄마다 따로 읽지 않음).
 * selling_costs.sql·cost_basis.sql 실행 전이면 해당 자료가 빈 목록이라 마진이 '계산 대기'로 나온다.
 * 표를 설치하라는 안내는 '입력이 필요해요' 알림(attention.ts)이 한다.
 */
export async function loadMarginData(db: Client, from: string): Promise<MarginData & { costsInstalled: boolean; basisInstalled: boolean }> {
  const [costs, basis, products, stock] = await Promise.all([
    loadCostRules(db), loadCostBasis(db, from),
    // 반품 재판매 옵션(이름이 8자리 코드)을 상품 이름으로 보여 주기 위한 이름 목록
    fetchAll<{ vendor_item_id: string; product_name: string }>((a, b) => db.from("products").select("vendor_item_id,product_name")
      .order("vendor_item_id").range(a, b)).catch(() => []),
    fetchAllIfExists<{ sku: string; name: string }>((a, b) => db.from("stock_products").select("sku,name").order("sku").range(a, b))
      .catch(() => null),
  ]);
  return {
    rules: costs.rules, rates: costs.rates, costsInstalled: costs.installed, basisInstalled: basis.installed,
    names: { products, stock: stock ?? [] },
    basis: { options: basis.options, skuCosts: basis.skuCosts, manualCosts: basis.manualCosts, fx: basis.fx, weekly: basis.weekly },
  };
}
