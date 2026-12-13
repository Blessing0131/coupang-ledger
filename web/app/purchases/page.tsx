import Link from "next/link";
import StockForm, { StockField } from "@/components/StockForm";
import HashTarget from "@/components/HashTarget";
import { StockHeader, StockSetup } from "@/components/StockHeader";
import { unitWon, won } from "@/lib/format";
import { sellingCostOn, sellingCostWon } from "@/lib/selling-costs";
import { currentStockCost, daysAfter, type Lot } from "@/lib/stock";
import { appliedRate, RATE_SOURCE_NAMES, skuCostOn } from "@/lib/unit-cost";
import { loadCostBasis } from "@/lib/supabase/cost-basis";
import { loadCostRules } from "@/lib/supabase/selling-costs";
import { todayKst } from "@/lib/supabase/read";
import { supabaseEnabled } from "@/lib/supabase/server";
import { loadPurchases, loadStock } from "@/lib/supabase/stock";
import { loadNamhaeStock } from "@/lib/supabase/namhae";
import { SOURCE_NAMES } from "@/lib/namhae-format";
import { draftFromItems, openOrders, unlinkedProducts } from "@/lib/namhae-stock";
import NamhaePurchase, { NamhaeLinkForm, type OpenNamhaeOrder } from "./NamhaePurchase";
import { skipNamhaeOrder } from "./namhae-actions";
import { deleteFxOverride } from "./fx-actions";
import FxOverrideForm from "./FxOverrideForm";
import MarginComparison, { type OptionSelling } from "./MarginComparison";
import { FinalizePurchase, PurchaseForm } from "./PurchaseForms";
import "../polish-b.css";
import "../namhae.css";

export const dynamic = "force-dynamic";

const FX_DAYS = 14;
const num = (value: number) => Number(value).toLocaleString("ko-KR", { maximumFractionDigits: 4 });

export default async function PurchasesPage({ searchParams }: {
  searchParams: Promise<{ sku?: string }>;
}) {
  if (!supabaseEnabled()) return <StockSetup title="매입·환율" enabled={false} />;
  const stock = await loadStock();
  if (!stock) return <StockSetup title="매입·환율" enabled />;
  const { db, products, options, lots, balances } = stock;
  const { sku } = await searchParams;
  const product = products.find((p) => p.sku === sku) ?? products[0];
  const today = todayKst();
  const weekStart = daysAfter(today, -new Date(today + "T00:00:00Z").getUTCDay());
  const { purchases, rates, namhae } = await loadPurchases(db);
  const fxDays = Array.from({ length: FX_DAYS }, (_, i) => daysAfter(today, -i));
  const [basis, costRules, nh] = await Promise.all([loadCostBasis(db, fxDays[FX_DAYS - 1]), loadCostRules(db), loadNamhaeStock(db)]);
  const nhOpen: OpenNamhaeOrder[] = openOrders(nh.orders, purchases).map((o) => ({
    orderNo: o.order_no, status: o.order_status, orderedOn: o.ordered_on ? String(o.ordered_on).slice(0, 10) : null,
    lines: draftFromItems(nh.items.filter((i) => i.order_no === o.order_no)),
  }));
  const nhLinks = Object.fromEntries(nh.links.map((l) => [l.product_code, l.sku]));
  const nhUnlinked = unlinkedProducts(nh.orders, nh.items, nh.links, nh.lines);
  const nhSkipped = nh.orders.filter((o) => o.purchase_skipped);
  const lineSources = new Map(nh.lines.map((l) => [`${l.purchase_id}/${l.line_no}`, l]));
  const todayRate = { ...appliedRate(today, basis), today };
  const selling: Record<string, OptionSelling> = {};
  for (const option of options) {
    const cost = sellingCostOn(option.vendor_item_id, today, costRules.rules, costRules.rates);
    const perUnit = sellingCostWon(0, 1, cost);
    selling[option.vendor_item_id] = {
      feePct: cost.feePct, perUnitWon: perUnit.logistics === null ? null : perUnit.logistics + perUnit.packing, from: cost.ruleFrom,
    };
  }
  const average = product ? skuCostOn(product.sku, today, basis.skuCosts) : null;
  const purchasesById = new Map(purchases.map((p) => [p.id, p]));
  const namhaeFreight = new Map<string, { paid: number; drafts: number }>();
  for (const purchase of purchases) {
    if (!purchase.namhae_order_no) continue;
    const info = namhaeFreight.get(purchase.namhae_order_no) ?? { paid: 0, drafts: 0 };
    if (purchase.finalized_at) info.paid += Number(purchase.freight_won);
    else info.drafts += 1;
    namhaeFreight.set(purchase.namhae_order_no, info);
  }
  const ordersByNo = new Map(namhae.map((n) => [n.order_no, n]));
  const allLots = new Map(lots.map((lot) => [lot.id, lot]));
  const productLots = lots.filter((lot) => product && lot.sku === product.sku);
  const productBalances = balances.filter((balance) => allLots.get(balance.lot_id)?.sku === product?.sku);
  const recent = productLots.filter((l) => l.unit_cny !== null && l.landed_won !== null)
    .sort((a, b) => (purchasesById.get(b.purchase_id!)?.purchased_on ?? "").localeCompare(purchasesById.get(a.purchase_id!)?.purchased_on ?? "")
      || b.created_at.localeCompare(a.created_at) || Number(b.line_no) - Number(a.line_no))[0];
  const lotsByPurchase = new Map<string, Lot[]>();
  for (const lot of lots) {
    if (!lot.purchase_id) continue;
    const group = lotsByPurchase.get(lot.purchase_id) ?? [];
    group.push(lot);
    lotsByPurchase.set(lot.purchase_id, group);
  }

  return <main>
    <HashTarget />
    <StockHeader title="매입·환율" href="/purchases" products={products} selected={product?.sku} />
    <section className="panel" aria-labelledby="terms-title">
      <h2 id="terms-title" className="sr-only">이 화면의 말 뜻</h2>
      <ul className="term-examples">
        <li><strong>1차 결제</strong>: 중국에서 물건을 살 때 내는 상품대금과 구매수수료</li>
        <li><strong>2차 결제</strong>: 물건이 도착한 뒤 남해운송에 내는 운임·통관비</li>
        <li><strong>원가 확정</strong>: 2차 결제까지 넣어 한 개당 원가를 정하는 것. 확정한 날 판매부터 그 원가로 마진을 계산해요</li>
        <li><strong>남해운송 주간 환율</strong>: 남해운송이 한 주 동안 쓰는 환율. 다음에 살 때의 예상 원가(재매입 예상)에만 써요</li>
      </ul>
    </section>
    <section className="panel" aria-labelledby="comparison-title">
      <h2 id="comparison-title">상품별 원가와 마진</h2>
      {product ? <MarginComparison key={product.sku} options={options.filter((o) => o.sku === product.sku)} rate={todayRate}
        selling={selling} average={average ? { won: Number(average.unit_cost_won), effectiveFrom: String(average.effective_from).slice(0, 10) } : null}
        actual={{ domestic: currentStockCost(productBalances, allLots, "domestic"), growth: currentStockCost(productBalances, allLots, "growth") }}
        recent={recent ? { id: recent.id, cny: Number(recent.unit_cny), fee: Number(recent.purchase_fee_won) / recent.quantity,
          shipping: (Number(recent.freight_won) + Number(recent.other_won)) / recent.quantity } : undefined} />
        : <p>먼저 <Link href="/inventory">재고의 상품 등록</Link>에서 내부 상품코드를 저장해 주세요.</p>}
    </section>

    <section className="panel" id="fx-daily" aria-labelledby="fx-title">
      <h2 id="fx-title">일별 환율 (원/위안)</h2>
      {!basis.installed ? <p className="panel-note">Supabase SQL Editor에서 cost_basis.sql을 한 번 실행하면 시장 환율이 매일 쌓이고 여기서 확인·수정할 수 있어요.</p> : <>
        <p className="panel-note">그날 쓰는 환율은 <strong>직접 입력 → 남해운송 주간 환율 → 시장 환율</strong> 순서로 정해요.
          시장 환율은 PC 프로그램이 매일 가져와요(주말·공휴일은 그 전 영업일 값). 이 환율은 오늘 환율 기준 원가와 재매입 예상에만 쓰고, 이미 확정한 매입 원가는 바뀌지 않아요.</p>
        <ul className="ledger-list fx-list">{fxDays.map((day) => {
          const applied = appliedRate(day, basis);
          const manual = basis.fx.find((r) => r.day === day && r.source === "manual");
          const market = basis.fx.find((r) => r.day === day && r.source === "market");
          return <li key={day}>
            <div>
              <strong>{day}</strong>
              <p className="ledger-sub">
                {applied.source ? RATE_SOURCE_NAMES[applied.source] : "환율 없음"}
                {applied.source === "market" && applied.rateDay !== day && ` (${applied.rateDay} 값)`}
                {applied.source === "weekly" && ` (${applied.rateDay} 시작 주)`}
                {applied.source !== "market" && market && ` · 시장 환율 ${num(market.krw_per_cny)}원`}
                {market?.provider === "mock" && " · 연습용 가짜 환율"}
              </p>
              {manual?.memo && <small className="fx-memo">메모: {manual.memo}</small>}
              {manual && <form action={deleteFxOverride}>
                <input type="hidden" name="day" value={day} />
                <button type="submit" className="link-button">직접 입력 지우기</button>
              </form>}
            </div>
            <span>{applied.rate === null ? "—" : `${num(applied.rate)}원`}</span>
          </li>;
        })}</ul>
        <p className="panel-note">남해운송 주간 환율을 쓰면 <a href="#weekly-rate" className="inline-link">남해운송 주간 환율 등록</a>에서 넣어 주세요.</p>
        <details className="stock-details">
          <summary>환율 직접 입력(그날 환율 고정)</summary>
          <FxOverrideForm today={today} suggested={todayRate.rate} />
        </details>
      </>}
    </section>

    <details className="panel stock-details" id="weekly-rate">
      <summary>남해운송 주간 환율 등록과 이력 (재매입 예상 원가용)</summary>
      <StockForm operation="rate" submit="주간 환율 저장">
        <div className="stock-grid">
          <StockField label="적용 시작일"><input type="date" name="valid_from" defaultValue={weekStart} required /></StockField>
          <StockField label="적용환율 (원/위안)"><input type="number" name="rate" min="0.0001" step="0.0001" required /></StockField>
          <StockField label="출처"><input name="source" defaultValue="남해운송 주간 적용환율" maxLength={250} required /></StockField>
        </div>
        <p className="panel-note">시작일부터 7일간 적용합니다. 남해운송의 공시 적용환율을 확인해 입력하세요.</p>
      </StockForm>
      {rates.length > 0 && <ul className="ledger-list">{rates.map((r) => <li key={r.valid_from}>
        <div><strong>{r.valid_from}~{r.valid_to}</strong><p className="ledger-sub">{r.source}</p></div>
        <span>{Number(r.krw_per_cny).toLocaleString("ko-KR")}원</span>
      </li>)}</ul>}
    </details>

    <section className="panel" id="namhae" aria-labelledby="namhae-title">
      <h2 id="namhae-title">남해운송 주문으로 매입 만들기</h2>
      {!nh.installed && <p className="panel-note">Supabase SQL Editor에서 namhae_stock.sql을 한 번 실행하면 남해운송 상품 연결과 수량·단가 칸을 쓸 수 있어요. 지금도 매입은 만들 수 있어요.</p>}
      <p className="panel-note">PC 프로그램이 가져온 남해운송 주문을 고르면 상품 줄이 미리 채워져요. 남해운송 자료에 수량·위안 단가가 없으면 직접 넣거나 남해운송 엑셀을 올려 주세요.</p>
      <NamhaePurchase orders={nhOpen} products={products} links={nhLinks} today={today} />
      {nh.installed && nhOpen.length > 0 && <details className="stock-details">
        <summary>매입으로 만들지 않을 주문 고르기</summary>
        <p className="panel-note">이미 손으로 넣은 매입처럼 다시 만들 필요가 없는 주문은 알림에서 빼요.</p>
        <ul className="ledger-list">{nhOpen.map((o) => <li key={o.orderNo}>
          <div><strong>{o.orderNo}</strong><p className="ledger-sub">{o.status} · 상품 {o.lines.length}개</p></div>
          <form action={skipNamhaeOrder}><input type="hidden" name="order_no" value={o.orderNo} /><input type="hidden" name="skip" value="1" />
            <button type="submit" className="link-button">매입으로 만들지 않기</button></form>
        </li>)}
        {nhSkipped.map((o) => <li key={o.order_no}>
          <div><strong>{o.order_no}</strong><p className="ledger-sub">매입으로 만들지 않기로 함</p></div>
          <form action={skipNamhaeOrder}><input type="hidden" name="order_no" value={o.order_no} /><input type="hidden" name="skip" value="0" />
            <button type="submit" className="link-button">되돌리기</button></form>
        </li>)}</ul>
      </details>}
      {nh.installed && nhUnlinked.length > 0 && <details className="stock-details" id="namhae-links">
        <summary>재고 상품과 연결 안 된 남해운송 상품 {nhUnlinked.length}개</summary>
        <p className="panel-note">한 번 연결하면 다음 매입부터 재고 상품이 자동으로 골라지고, 재고 화면에서 남해운송 상태로 옮기라고 알려 드려요.</p>
        <ul className="ledger-list namhae-unlinked">{nhUnlinked.map((u) => <li key={u.key}>
          <div><strong>{u.name}</strong><p className="ledger-sub">{u.option ? `${u.option} · ` : ""}주문 {u.orderNo}</p></div>
          {products.length ? <NamhaeLinkForm productKey={u.key} name={u.name} products={products} /> : <span className="ledger-sub">재고 상품을 먼저 등록</span>}
        </li>)}</ul>
      </details>}
    </section>

    {product && <section className="panel" aria-labelledby="purchase-new">
      <h2 id="purchase-new">새 매입</h2>
      <PurchaseForm key={product.sku} products={products} selected={product.sku} orders={namhae} today={today} />
    </section>}

    {product && <section aria-labelledby="purchase-list">
      <h2 id="purchase-list">매입 내역 · {product.name}</h2>
      {!productLots.some((l) => l.purchase_id) && <p className="panel-note">이 상품의 매입 기록이 없어요.</p>}
      {purchases.filter((p) => (lotsByPurchase.get(p.id) ?? []).some((l) => l.sku === product.sku)).map((p) => {
        const order = p.namhae_order_no ? ordersByNo.get(p.namhae_order_no) : undefined;
        const allocation = order ? namhaeFreight.get(order.order_no) : undefined;
        const freightBalance = order?.shipping_payment_status === "Y" && order.shipping_amount !== null
          ? Math.max(0, Number(order.shipping_amount) - (allocation?.paid ?? 0)) : null;
        const freight = allocation?.drafts === 1 ? freightBalance : null;
        const lines = (lotsByPurchase.get(p.id) ?? []).slice().sort((a, b) => Number(a.line_no) - Number(b.line_no));
        return <article key={p.id} className="panel stock-purchase">
          <div className="product-head">
            <h3>{p.purchased_on} · {p.supplier}</h3>
            <span className="product-id">{p.finalized_at ? "원가 확정" : "2차 비용 확인 필요"}</span>
          </div>
          <p className="panel-note">1차 결제 {p.paid_on} · 실제 환율 {Number(p.actual_rate)}원/위안 · 상품대금 {won(Number(p.goods_won))} · 구매수수료 {won(Number(p.purchase_fee_won))}</p>
          {p.deposit_on && <p className="panel-note">예치금 충전 {p.deposit_on}</p>}
          {order && <p className="panel-note">남해운송 {order.order_no} · {order.shipping_amount === null ? "운임 미확정" : won(Number(order.shipping_amount))}
            {order.shipping_payment_status === "Y" ? " · 결제 완료" : ""}
            {!p.finalized_at && freightBalance !== null && ` · 배분 가능액 ${won(freightBalance)}`}</p>}
          {p.finalized_at && (() => {
            const day = new Date(Date.parse(p.finalized_at) + 9 * 3_600_000).toISOString().slice(0, 10);
            const avg = skuCostOn(product.sku, day, basis.skuCosts);
            return avg && String(avg.effective_from).slice(0, 10) === day ? <p className="panel-note">
              {day}에 원가 확정 → 이날 판매부터 {product.sku} 매입 평균 원가 {unitWon(Math.round(Number(avg.unit_cost_won)))} 적용
            </p> : null;
          })()}
          {p.finalized_at && <p className="panel-note">2차 결제 {p.second_paid_on} · 운임 {won(Number(p.freight_won))}
            {" · "}기타 입고비 {won(Number(p.other_won))} · {p.freight_basis === "value" ? "상품가 비례" : "수량 비례"}</p>}
          <div className="stock-table-wrap card-rows-wrap">
            <table className="stock-table card-rows">
              <thead><tr><th>상품코드</th><th>수량</th><th>위안 단가</th><th>운임 배분액</th><th>기타 배분액</th><th>개당 입고원가</th></tr></thead>
              <tbody>{lines.map((lot) => {
                const src = lineSources.get(`${p.id}/${lot.line_no}`);
                const tag = (from: string | undefined) => from ? <small className={from === "typed" ? "namhae-typed" : "namhae-from"}>
                  {SOURCE_NAMES[from as keyof typeof SOURCE_NAMES] ?? from}</small> : null;
                return <tr key={lot.id}>
                <th scope="row">{lot.sku} · {p.id.slice(0, 8)}-{lot.line_no}</th>
                <td data-label="수량"><span>{lot.quantity}개 {tag(src?.quantity_from)}</span></td>
                <td data-label="위안 단가"><span>{Number(lot.unit_cny)}위안 {tag(src?.price_from)}</span></td>
                <td data-label="운임 배분액"><span>{lot.freight_won === null ? "—" : won(Number(lot.freight_won))}</span></td>
                <td data-label="기타 배분액"><span>{lot.other_won === null ? "—" : won(Number(lot.other_won))}</span></td>
                <td data-label="개당 입고원가"><span>{lot.landed_won === null ? "미확정" : unitWon(Number(lot.landed_won) / lot.quantity)}</span></td>
              </tr>;
              })}</tbody>
            </table>
          </div>
          {!p.finalized_at && <FinalizePurchase id={p.id} today={today} paidOn={p.paid_on} suggestedFreight={freight} />}
        </article>;
      })}
    </section>}
  </main>;
}
