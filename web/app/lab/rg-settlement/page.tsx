import { supabaseEnabled } from "@/lib/data";
import { observedRgCosts, validDay, type RgSettlementLine } from "@/lib/rg-settlement";
import { won } from "@/lib/format";
import { fetchAll, missingRelation, todayKst } from "@/lib/supabase/read";
import { signedInClient } from "@/lib/supabase/server";
import RgSettlementForm from "./RgSettlementForm";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const shift = (day: string, delta: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);
const pct = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}%`);
const perUnit = (value: number | null, vat = 1) => (value === null ? "자료 없음" : won(value * vat));

async function loadLines(from: string, to: string): Promise<RgSettlementLine[] | null> {
  const db = await signedInClient();
  try {
    return await fetchAll<RgSettlementLine>((start, end) => db.from("rg_settlement_lines")
      .select("report_type,order_id,shipment_id,vendor_item_id,transaction_type,recognized_on,seq,settlement_type,product_name,option_name,quantity,sales_amount,fee_won,fee_vat_won,cost_won,size_tier,cycle_end")
      .gte("recognized_on", from).lte("recognized_on", to)
      .order("recognized_on").order("report_type").order("order_id").order("vendor_item_id").order("seq").range(start, end));
  } catch (error) {
    if (missingRelation(error)) return null;
    throw error;
  }
}

/** 로켓그로스 정산 리포트 업로드와 옵션별 실제 수수료율·물류비 (개발 중 메뉴) */
export default async function RgSettlementPage({ searchParams }: Props) {
  if (!supabaseEnabled()) {
    return <main><h1>로켓그로스 정산 리포트</h1><p className="panel-note">장부 서버(Supabase)에 연결해야 쓸 수 있어요.</p></main>;
  }
  const params = await searchParams;
  const today = todayKst();
  const pick = (value: unknown, fallback: string) => (validDay(value) ? value : fallback);
  const to = pick(params.to, today);
  const from = pick(params.from, shift(to, -30));
  const lines = await loadLines(from, to);
  const options = lines ? observedRgCosts(lines, from, to) : [];
  const suggested = options.filter((o) => o.feePctVatExcluded !== null || o.logisticsPerUnitVatExcluded !== null);

  return (
    <main>
      <header className="page-header"><div className="header-row"><h1>로켓그로스 정산 리포트</h1></div></header>
      <p className="lead">쿠팡 정산 리포트에 적힌 실제 판매수수료와 입출고비·배송비로 옵션별 비용을 확인해요. 정산 기준 자료라 일별 장부와 따로 봐요.</p>
      {lines === null
        ? <p className="panel-note">정산 리포트 저장 표가 아직 없어요. Supabase SQL Editor에서 rg_settlement.sql을 한 번 실행해 주세요.</p>
        : <RgSettlementForm />}

      <form className="panel entry-form" method="get">
        <h2>기간 (매출인식일)</h2>
        <label>시작일 <input type="date" name="from" defaultValue={from} /></label>
        <label>종료일 <input type="date" name="to" defaultValue={to} /></label>
        <button className="btn" type="submit">보기</button>
      </form>

      {lines !== null && <section className="panel" aria-labelledby="rg-options-title">
        <h2 id="rg-options-title">옵션별 실제 비용</h2>
        {options.length === 0 ? <p className="panel-note">이 기간에 올린 정산 리포트 자료가 없어요.</p> : <div className="calendar-scroll">
          <table className="daily-items-table">
            <thead><tr><th scope="col">옵션</th><th scope="col">판매수량</th><th scope="col">판매수수료율</th><th scope="col">개당 물류비</th></tr></thead>
            <tbody>{options.map((o) => <tr key={o.vendorItemId}>
              <th scope="row">{o.name || "상품명 자료 없음"}<small>옵션 {o.vendorItemId}</small><small>리포트 {o.lines.toLocaleString("ko-KR")}줄</small></th>
              <td>{o.quantity.toLocaleString("ko-KR")}개</td>
              <td>{pct(o.feePctVatExcluded)}<small>부가세 별도</small>{pct(o.feePctVatIncluded)}<small>부가세 포함</small></td>
              <td>{perUnit(o.logisticsPerUnitVatExcluded)}<small>부가세 별도(리포트 금액)</small>
                {perUnit(o.logisticsPerUnitVatExcluded, 1.1)}<small>부가세 포함(×1.1)</small>
                <small>입출고 {perUnit(o.warehousingPerUnitVatExcluded)} · 배송 {perUnit(o.shippingPerUnitVatExcluded)}</small></td>
            </tr>)}</tbody>
          </table>
        </div>}
        <p className="panel-note">수수료율 = 판매수수료 ÷ 판매액(판매가×수량). 개당 물류비 = (발생비용 − 할인가 + 추가비용) ÷ 판매수량이며,
          할인가·추가비용의 뜻과 부가세 별도 여부는 실제 리포트로 확인 중이에요. 정산취소 줄은 빼서 계산해요.</p>
      </section>}

      {suggested.length > 0 && <section className="panel" aria-labelledby="rg-suggest-title">
        <h2 id="rg-suggest-title">판매비용에 쓸 수 있는 값</h2>
        <div className="calendar-scroll">
          <table className="daily-items-table">
            <thead><tr><th scope="col">옵션</th><th scope="col">수수료율 (부가세 별도)</th><th scope="col">개당 물류비 (부가세 별도)</th></tr></thead>
            <tbody>{suggested.map((o) => <tr key={o.vendorItemId}>
              <th scope="row">{o.name || "상품명 자료 없음"}<small>옵션 {o.vendorItemId} · {o.quantity.toLocaleString("ko-KR")}개 기준</small></th>
              <td>{pct(o.feePctVatExcluded)}</td>
              <td>{o.logisticsPerUnitVatExcluded === null ? "자료 없음" : won(o.logisticsPerUnitVatExcluded)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="panel-note">판매비용 화면에서 이 옵션의 수수료율과 개당 물류비(‘부가세 별도’ 체크)로 넣을 수 있어요. 판매가 적은 옵션은 값이 흔들릴 수 있어요.</p>
      </section>}
    </main>
  );
}
