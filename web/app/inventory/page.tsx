import Link from "next/link";
import StockForm, { StockField } from "@/components/StockForm";
import { StockHeader, StockSetup } from "@/components/StockHeader";
import { LOCATION_NAMES, MOVEMENT_NAMES, stockSummary, type Location } from "@/lib/stock";
import { supabaseEnabled } from "@/lib/supabase/server";
import { GRADE_NAMES, GRADES } from "@/lib/unit-cost";
import { loadPurchases, loadStock, loadStockActivity } from "@/lib/supabase/stock";
import { loadNamhaeStock } from "@/lib/supabase/namhae";
import { moveSuggestions, statusesWithoutRule } from "@/lib/namhae-stock";
import { NamhaeMoveList, NamhaeRuleRow } from "./NamhaeMoves";
import HashTarget from "@/components/HashTarget";
import { LocationMove, ReceiveReturn, SaleIssue } from "./InventoryForms";
import "../polish-b.css";
import "../namhae.css";

export const dynamic = "force-dynamic";
const RULE_ORDER = ["ordered", "china", "transit", "domestic", "growth", ""];
const num = (value: number) => Number(value).toLocaleString("ko-KR");
const shownLocations: Location[] = ["ordered", "china", "transit", "domestic", "growth", "domestic_check",
  "growth_check", "china_bad", "domestic_bad", "growth_bad"];

export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ sku?: string; option?: string }> }) {
  if (!supabaseEnabled()) return <StockSetup title="재고" enabled={false} />;
  const stock = await loadStock();
  if (!stock) return <StockSetup title="재고" enabled />;
  const { sku, option } = await searchParams;
  const { db, products, options, lots, balances } = stock;
  // 판매비용 화면의 '재고에서 등급 정하기'로 들어오면 그 옵션 ID를 미리 넣고 연결 칸을 펼친다.
  const optionId = option && /^\d{1,30}$/.test(option) ? option : undefined;
  const linkedOption = optionId ? options.find((o) => o.vendor_item_id === optionId) : undefined;
  const product = products.find((p) => p.sku === (sku ?? linkedOption?.sku)) ?? products[0];
  const productLots = lots.filter((l) => l.sku === product?.sku);
  const lotMap = new Map(productLots.map((l) => [l.id, l]));
  const productBalances = balances.filter((b) => lotMap.has(b.lot_id));
  const totals = stockSummary(productBalances, lotMap);
  const linked = options.filter((o) => o.sku === product?.sku);
  const activity = product ? await loadStockActivity(db, product.sku, productLots) : null;
  const nh = await loadNamhaeStock(db);
  const { purchases } = nh.installed ? await loadPurchases(db) : { purchases: [] };
  const moves = nh.installed ? moveSuggestions({ ...nh, purchases, lots, balances, options }) : [];
  const unruled = nh.installed ? statusesWithoutRule(nh.orders, nh.items, nh.rules) : [];
  const productName = (code: string) => products.find((p) => p.sku === code)?.name ?? code;

  return <main>
    <HashTarget />
    <StockHeader title="재고" href="/inventory" products={products} selected={product?.sku} />
    {nh.installed && (moves.length > 0 || nh.orders.length > 0) && <section className="panel" id="namhae-moves" aria-labelledby="namhae-moves-title">
      <h2 id="namhae-moves-title">남해운송 상태로 옮기기 제안{moves.length ? ` ${moves.length}건` : ""}</h2>
      <p className="panel-note">남해운송 주문에 연결한 매입의 재고 위치와 남해운송 상태가 다르면 알려 드려요. 자동으로 옮기지 않으니 확인하고 하나씩 눌러 주세요.</p>
      <NamhaeMoveList moves={moves} names={Object.fromEntries(moves.map((m) => [m.sku, productName(m.sku)]))} />
      <details className="stock-details" id="namhae-rules">
        <summary>남해운송 상태 → 재고 위치 ({nh.rules.length}개{unruled.length ? ` · 규칙 없는 상태 ${unruled.length}개` : ""})</summary>
        <p className="panel-note">‘추정’은 남해운송 설명서로 아직 확인하지 않은 처음 값이에요. 실제와 다르면 고쳐 주세요. ‘국내 도착’은 옮길 때 국내 창고와 로켓그로스 중에서 골라요.</p>
        <ul className="namhae-rules">
          {unruled.map((status) => <NamhaeRuleRow key={`new:${status}`} status={status} />)}
          {nh.rules.slice().sort((a, b) => RULE_ORDER.indexOf(a.location ?? "") - RULE_ORDER.indexOf(b.location ?? "")
            || a.status_text.localeCompare(b.status_text)).map((rule) => <NamhaeRuleRow key={rule.status_text} rule={rule} />)}
          <NamhaeRuleRow key="new" />
        </ul>
      </details>
    </section>}
    {product && <section className="panel" aria-labelledby="balance-title">
      <div className="panel-head">
        <h2 id="balance-title">{product.name}</h2>
        <Link href={`/purchases?sku=${encodeURIComponent(product.sku)}`} className="more">원가·마진 보기</Link>
      </div>
      <dl className="product-figures stock-metrics">
        <div><dt>판매지 현재고</dt><dd>{num(totals.onHand)}개</dd></div>
        <div><dt>판매지 입고 예정</dt><dd>{num(totals.incoming)}개</dd></div>
        <div><dt>판매 가능</dt><dd>{num(totals.available)}개</dd></div>
        <div><dt>안전재고</dt><dd>{num(product.safety_stock)}개</dd></div>
      </dl>
      {totals.available < product.safety_stock && <p className="form-error" role="status">
        안전재고보다 {num(product.safety_stock - totals.available)}개 부족해요.
      </p>}
      {totals.awaitingCost > 0 && <p className="panel-note">입고 수량 중 {num(totals.awaitingCost)}개가 원가 확정 대기 중이에요.</p>}
      <div className="stock-table-wrap">
        <table className="stock-table">
          <thead><tr><th>위치·상태</th><th>수량</th></tr></thead>
          <tbody>{shownLocations.map((location) => <tr key={location}>
            <th scope="row">{LOCATION_NAMES[location]}</th><td>{num(totals.positions.get(location) ?? 0)}개</td>
          </tr>)}</tbody>
        </table>
      </div>
      {linked.length > 0 && <p className="panel-note">연결한 옵션 {linked.map((o) => `${o.vendor_item_id} (${o.channel === "growth" ? "로켓그로스" : "판매자 배송"}`
        + `${o.grade ? ` · ${GRADE_NAMES[o.grade]}` : ""})`).join(", ")}</p>}
    </section>}

    <details className="panel stock-details" open={!product}>
      <summary>상품 등록·안전재고 변경</summary>
      <StockForm operation="product" submit="상품 저장">
        <div className="stock-grid">
          <StockField label="내부 상품코드"><input name="sku" maxLength={60} required /></StockField>
          <StockField label="상품명"><input name="name" maxLength={150} required /></StockField>
          <StockField label="안전재고"><input name="safety" type="number" min={0} defaultValue={0} required /></StockField>
        </div>
        <p className="panel-note">기존 상품코드를 입력하면 상품명과 안전재고를 갱신해요.</p>
      </StockForm>
    </details>

    {product && activity && <div key={product.sku}>
      <details className="panel stock-details" id="option-link" open={Boolean(optionId)}>
        <summary>쿠팡 옵션·판매방식 연결{optionId && ` · 옵션 ${optionId}`}</summary>
        <StockForm operation="option" submit="옵션 연결 저장">
          <input type="hidden" name="sku" value={product.sku} />
          {optionId && !linkedOption && <p className="panel-note">옵션 {optionId}은 아직 재고 상품에 연결되지 않았어요. 위에서 같은 상품을 고른 뒤 판매방식과 등급을 정해 저장하세요.</p>}
          <div className="stock-grid">
            <StockField label="쿠팡 옵션 ID"><input name="vendor_item_id" pattern="[0-9]{1,30}" inputMode="numeric" required defaultValue={optionId} /></StockField>
            <StockField label="판매방식"><select name="channel" defaultValue={linkedOption?.channel === "growth" || (optionId && !linkedOption) ? "growth" : "domestic"}><option value="domestic">판매자 배송</option><option value="growth">로켓그로스</option></select></StockField>
            <StockField label="등급 (반품 재판매)"><select name="grade" defaultValue={linkedOption?.grade && linkedOption.grade !== "new" ? linkedOption.grade : "new"}>
              {GRADES.map((grade) => <option key={grade} value={grade}>{GRADE_NAMES[grade]}</option>)}
            </select></StockField>
            <StockField label="비교용 판매가 (원, 선택)"><input name="price" type="number" min={1} /></StockField>
          </div>
          <p className="panel-note">로켓그로스 반품 재판매 옵션(최상·상·중·하)도 같은 재고 상품에 연결하고 등급을 골라 주세요. 같은 상품의 매입 평균 원가를 함께 써요.
            수수료율·물류비는 <Link href="/costs">판매비용</Link> 화면에서 넣어요. 이미 연결한 옵션 ID를 다시 넣으면 판매방식·등급이 바뀌어요.</p>
        </StockForm>
      </details>
      <details className="panel stock-details">
        <summary>시작 재고·실사 증가 입력</summary>
        <StockForm operation="opening" submit="재고 추가">
          <input type="hidden" name="sku" value={product.sku} />
          <div className="stock-grid">
            <StockField label="기록 유형"><select name="kind"><option value="opening">시작 재고</option><option value="count_in">실사 증가</option></select></StockField>
            <StockField label="위치"><select name="location" defaultValue="domestic">
              {(["china", "transit", "domestic", "growth"] as const).map((loc) => <option key={loc} value={loc}>{LOCATION_NAMES[loc]}</option>)}
            </select></StockField>
            <StockField label="수량"><input name="quantity" type="number" min={1} required /></StockField>
            <StockField label="확인한 개당 원가 (원)"><input name="unit" type="number" min={0} required /></StockField>
            <StockField label="실사 사유 또는 시작 재고 메모"><input name="memo" maxLength={200} /></StockField>
          </div>
        </StockForm>
      </details>
      <details className="panel stock-details"><summary>재고 이동·검수·불량·실사 감소</summary>
        <LocationMove lots={productLots} balances={productBalances} />
      </details>
      <details className="panel stock-details">
        <summary>판매 출고와 원가 연결 ({activity.sales.length}건 대기)</summary>
        <SaleIssue lots={productLots} balances={productBalances} sales={activity.sales} />
      </details>
      <details className="panel stock-details"><summary>판매 반품 접수</summary>
        <ReceiveReturn lots={productLots} returns={activity.returns} />
      </details>
      <section className="panel" aria-labelledby="history-title">
        <h2 id="history-title">최근 재고 이력</h2>
        {activity.movements.length === 0 && <p className="panel-note">아직 재고 이력이 없어요.</p>}
        <ul className="ledger-list">{activity.movements.map((movement) => <li key={movement.id}>
          <div>
            <strong>{MOVEMENT_NAMES[movement.kind]} · {num(movement.quantity)}개</strong>
            <p className="ledger-sub">{[movement.from_location, movement.to_location].filter((loc) => loc !== null)
              .map((loc) => LOCATION_NAMES[loc]).join(" → ") || "판매 출고"}{movement.memo && ` · ${movement.memo}`}</p>
          </div>
          <span className="ledger-sub">{new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short" })
            .format(new Date(movement.created_at))}</span>
        </li>)}</ul>
      </section>
    </div>}
  </main>;
}
