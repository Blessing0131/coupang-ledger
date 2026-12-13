import Link from "next/link";
import CostForm from "@/components/CostForm";
import { sellingCostOn } from "@/lib/selling-costs";
import { supabaseEnabled } from "@/lib/supabase/server";
import { loadSellingCosts, type CostChannel } from "@/lib/supabase/selling-costs";
import { deleteCostRule } from "./actions";
import CostRuleForm from "./CostRuleForm";

export const dynamic = "force-dynamic";

const CHANNEL_NAMES: Record<CostChannel, string> = { seller: "판매자배송", growth: "로켓그로스" };
const num = (value: number) => Number(value).toLocaleString("ko-KR");
const shortDate = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

function Setup({ message }: { message: string }) {
  return <main>
    <header className="page-header"><div className="header-row"><h1>판매비용</h1></div></header>
    <section className="panel"><p>{message}</p><Link href="/daily" className="more">일별 장부로 돌아가기</Link></section>
  </main>;
}

export default async function CostsPage() {
  if (!supabaseEnabled()) return <Setup message="장부 서버(Supabase)를 연결하면 이 화면에서 옵션별 판매비용을 입력할 수 있어요." />;
  const data = await loadSellingCosts();
  if (!data) return <Setup message="Supabase SQL Editor에서 supabase/selling_costs.sql을 한 번 실행해 주세요. 그다음 이 화면이 열려요." />;
  const { today, options, rules, rates } = data;

  const rows = options.map((option) => {
    const cost = sellingCostOn(option.vendorItemId, today, rules, rates);
    const history = rules.filter((r) => r.vendor_item_id === option.vendorItemId)
      .sort((a, b) => b.effective_from.localeCompare(a.effective_from));
    const noUnitCost = option.unitCost === null && option.stockSku === null;
    return { option, cost, history, noUnitCost, pending: cost.missing.length > 0 || noUnitCost };
  }).sort((a, b) => Number(b.pending) - Number(a.pending)
    || (b.option.lastSeen ?? "").localeCompare(a.option.lastSeen ?? "")
    || a.option.name.localeCompare(b.option.name, "ko"));
  const pendingCount = rows.filter((r) => r.pending).length;

  return (
    <main className="costs-page">
      <header className="page-header"><div className="header-row"><h1>판매비용</h1></div></header>
      <section className="panel">
        <p>
          옵션마다 <strong>판매수수료율</strong>, <strong>개당 물류비</strong>, <strong>포장비</strong>, <strong>개당 원가</strong>를 정해 두면 일별 장부에서 상품별 마진을 계산해요.
        </p>
        <ul className="costs-help">
          <li><strong>수수료율</strong>은 쿠팡 매출내역 자료에서 옵션별로 자동으로 가져와요(구매확정된 판매가 있어야 들어와요). 다르면 직접 고칠 수 있어요.</li>
          <li><strong>로켓그로스 입출고비·배송비</strong>는 쿠팡이 API로 주지 않아요. Wing → 정산 → 로켓그로스 정산현황 → 로켓그로스 수수료 &amp; 비용 가이드의 입출고/배송 비용 계산기에서 확인해 넣어 주세요. 반품 재판매 등급(최상·상·중·하) 옵션도 옵션마다 따로 넣어요.</li>
          <li><strong>판매자배송 택배비</strong>는 실제 택배 계약 금액을 넣어 주세요.</li>
        </ul>
        <p className={pendingCount ? "costs-summary warn" : "costs-summary"}>
          {pendingCount ? `입력이 필요한 옵션 ${pendingCount}개` : "모든 옵션의 판매비용과 원가가 입력돼 있어요."} · 전체 {rows.length}개
        </p>
      </section>

      {rows.length === 0 && <p className="empty">최근 180일에 판매된 옵션이 아직 없어요. 수집기가 주문을 가져오면 여기에 나타나요.</p>}

      {rows.map(({ option, cost, history, noUnitCost, pending }) => {
        const growth = option.channels.includes("growth");
        return (
          <details key={option.vendorItemId} className={pending ? "panel cost-card needs-cost" : "panel cost-card"} open={pending}>
            <summary>
              <span className="cost-card-name">{option.name}</span>
              <span className="cost-card-meta">
                옵션 {option.vendorItemId}
                {option.channels.length > 0 ? ` · ${option.channels.map((c) => CHANNEL_NAMES[c]).join("·")}` : " · 판매방식 확인 전"}
                {option.lastSeen && ` · 최근 판매 ${shortDate(option.lastSeen)}`}
              </span>
              <span className="cost-card-values">
                수수료 {cost.feePct === null ? <b className="cost-missing">입력 필요</b> : `${cost.feePct}% (${cost.feeSource === "manual" ? "직접 입력" : "쿠팡 자료"})`}
                {" · "}물류비 {cost.logisticsWon === null ? <b className="cost-missing">입력 필요</b> : `${num(cost.logisticsWon)}원`}
                {cost.packingWon > 0 && ` · 포장비 ${num(cost.packingWon)}원`}
                {" · "}원가 {option.stockSku ? `재고 상품 ${option.stockSku}` : option.unitCost === null
                  ? <b className="cost-missing">입력 필요</b> : `${num(option.unitCost)}원`}
              </span>
            </summary>

            <p className="panel-note">
              {cost.coupangFee
                ? `쿠팡 매출내역 수수료율 ${cost.coupangFee.pct}% (부가세 별도, ${shortDate(cost.coupangFee.firstSeen)}~${shortDate(cost.coupangFee.lastSeen)} 결제분)`
                : "아직 쿠팡 수수료 자료가 없어요. 구매확정된 판매가 생기면 자동으로 들어와요."}
            </p>

            {history.length > 0 && (
              <ul className="cost-history" aria-label="입력한 판매비용 이력">
                {history.map((rule) => (
                  <li key={rule.effective_from}>
                    <span>
                      {rule.effective_from === "2000-01-01" ? "모든 기간" : `${rule.effective_from}부터`}
                      {" · "}수수료 {rule.fee_pct === null ? "쿠팡 값" : `${Number(rule.fee_pct)}%`}
                      {" · "}물류비 {rule.logistics_won === null ? "미입력" : `${num(rule.logistics_won)}원${rule.vat_excluded ? "(부가세 별도)" : ""}`}
                      {Number(rule.packing_won) > 0 && ` · 포장비 ${num(rule.packing_won)}원`}
                      {rule.memo && <small>{rule.memo}</small>}
                    </span>
                    <form action={deleteCostRule}>
                      <input type="hidden" name="vendorItemId" value={option.vendorItemId} />
                      <input type="hidden" name="from" value={rule.effective_from} />
                      <button type="submit" className="link-button">지우기</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}

            <div className="unit-cost-box">
              <p className="panel-note">
                {option.stockSku
                  ? `개당 원가는 재고 상품 ${option.stockSku}의 매입 원가를 써요. 매입·환율에서 원가를 확정해 주세요.`
                  : noUnitCost ? "개당 원가가 없어요. 매입·재고에 연결하기 전까지 쓸 원가를 넣어 주세요." : `개당 원가 ${num(option.unitCost!)}원 (직접 입력)`}
              </p>
              {!option.stockSku && <CostForm vendorItemId={option.vendorItemId} unitCost={option.unitCost} today={today}
                monthStart={today.slice(0, 8) + "01"} />}
            </div>

            <CostRuleForm vendorItemId={option.vendorItemId} today={today} hasRules={history.length > 0} growth={growth}
              coupangFeePct={cost.coupangFee?.pct ?? null}
              current={{ feePct: cost.feePct, manualFee: cost.feeSource === "manual", logisticsWon: cost.logisticsWon,
                packingWon: cost.packingWon, vatExcluded: cost.vatExcluded }} />
          </details>
        );
      })}
    </main>
  );
}
