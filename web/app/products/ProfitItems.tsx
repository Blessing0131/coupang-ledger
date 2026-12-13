import Link from "next/link";
import { channelNames } from "@/lib/daily-sales";
import { won } from "@/lib/format";
import type { MissingPart } from "@/lib/margin";
import type { OptionProfit, ProductProfit, ProfitWarning } from "@/lib/profit";
import { GRADE_NAMES } from "@/lib/unit-cost";

const MISSING_NAMES: Record<MissingPart, string> = { fee: "수수료율", logistics: "물류비", cost: "원가" };
const num = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 1 });
const pct = (rate: number | null) => (rate === null ? "" : `${(rate * 100).toFixed(1)}%`);
const minus = (value: number) => (value === 0 ? "0원" : value < 0 ? `+${won(-value)}` : `−${won(value)}`);

function Warning({ warning }: { warning: ProfitWarning }) {
  if (warning === "loss") return <span className="profit-badge loss">적자</span>;
  if (warning === "low") return <span className="profit-badge low">마진율 10% 미만</span>;
  return null;
}

function Value({ margin, rate }: { margin: number | null; rate: number | null }) {
  if (margin === null) return <span className="margin-value margin-pending">마진 계산 대기</span>;
  return <span className={margin < 0 ? "margin-value loss" : "margin-value"}>
    <strong>{won(margin)}</strong>{rate !== null && <small>{pct(rate)}</small>}
  </span>;
}

function optionMeta(o: OptionProfit) {
  const grade = o.grade && o.grade !== "new" ? `등급 ${GRADE_NAMES[o.grade]}` : o.resale ? "반품 재판매" : null;
  return [o.channel && channelNames[o.channel], grade, o.tentative && "주문 기준 잠정 포함", `옵션 ${o.vendorItemId}`].filter(Boolean).join(" · ");
}

/** 옵션 한 줄의 손익 내역(열: 수량·매출·수수료·물류비·포장비·원가·마진·마진율, 단계 5에서 광고비·광고 수익률) */
function Figures({ o }: { o: OptionProfit }) {
  const known = o.margin !== null;
  return <div className="margin-breakdown">
    <dl>
      <div><dt>수량</dt><dd>{num(o.quantity)}개</dd></div>
      <div><dt>매출</dt><dd>{won(o.revenue)}</dd></div>
      {o.pendingRevenue !== 0 && known && <div><dt>마진 계산 대기 매출<small> 원가·판매비용이 없던 날</small></dt><dd>{minus(o.pendingRevenue)}</dd></div>}
      {known && <>
        <div><dt>판매수수료</dt><dd>{minus(o.fee)}</dd></div>
        <div><dt>물류비·포장비</dt><dd>{minus(o.logistics)}</dd></div>
        <div><dt>매입원가</dt><dd>{minus(o.cost)}</dd></div>
      </>}
      {/* 단계 5(상품별 광고): advertising·adReturn 을 채우면 여기에 광고비와 광고 수익률이 보인다. */}
      {o.advertising !== null && <div><dt>광고비{o.adReturn !== null && <small> 광고 수익률 {pct(o.adReturn)}</small>}</dt><dd>{minus(o.advertising)}</dd></div>}
      <div className="margin-breakdown-total"><dt>판매 마진</dt><dd><Value margin={o.margin} rate={o.marginRate} /></dd></div>
    </dl>
    {(o.margin === null || o.pendingRevenue !== 0) && <p className="panel-note">
      {o.missing.map((part) => MISSING_NAMES[part]).join("·") || "판매비용·원가"}이(가) 없는 판매는 0원으로 치지 않고 마진에서 뺐어요.{" "}
      <Link href={`/costs#option-${o.vendorItemId}`}>판매비용·원가 넣기</Link>
    </p>}
  </div>;
}

function optionTitle(o: OptionProfit, productName: string) {
  if (o.name && o.name !== productName) return o.name;
  return !o.resale && (o.grade ?? "new") === "new" ? `${productName} (기본 옵션)` : `옵션 ${o.vendorItemId}`;
}

function OptionRow({ o, title }: { o: OptionProfit; title: string }) {
  const state = o.margin === null ? " pending" : o.warning === "loss" ? " loss-row" : "";
  return <details className={`margin-row${state}`}>
    <summary>
      <span className="margin-row-main">
        <strong>{title}</strong>
        <small>{optionMeta(o)}</small>
        <span className="margin-row-sales">{num(o.quantity)}개 · {won(o.revenue)} <Warning warning={o.warning} /></span>
        {o.margin !== null && o.pendingRevenue !== 0 && <small className="profit-partial">마진은 일부: 대기 매출 {won(o.pendingRevenue)} 뺌</small>}
      </span>
      <Value margin={o.margin} rate={o.marginRate} />
    </summary>
    <Figures o={o} />
  </details>;
}

/** 상품별 손익 카드: 상품 → 옵션(등급) 펼쳐 보기. 휴대폰에서 표 대신 카드 줄. */
export default function ProfitItems({ products }: { products: ProductProfit[] }) {
  return <ul className="margin-groups profit-products" aria-label="상품별 손익">
    {products.map((p) => <li key={p.key} className={`margin-group${p.warning === "loss" ? " loss-group" : ""}`}>
      {p.options.length === 1
        ? <OptionRow o={p.options[0]} title={p.name} />
        : <details className="profit-group">
          <summary className="margin-group-head">
            <span className="margin-row-main">
              <strong>{p.name}</strong>
              <small>옵션 {p.options.length}개{p.sku ? ` · 재고 상품 ${p.sku}` : ""}{p.pendingCount ? ` · 대기 ${p.pendingCount}개` : ""} · 눌러서 옵션 보기</small>
              <span className="margin-row-sales">{num(p.quantity)}개 · {won(p.revenue)} <Warning warning={p.warning} /></span>
              {p.margin !== null && p.pendingRevenue !== 0 && <small className="profit-partial">마진은 일부: 대기 매출 {won(p.pendingRevenue)} 뺌</small>}
            </span>
            <Value margin={p.margin} rate={p.marginRate} />
          </summary>
          {p.options.map((o) => <OptionRow key={o.key} o={o} title={optionTitle(o, p.name)} />)}
        </details>}
    </li>)}
  </ul>;
}
