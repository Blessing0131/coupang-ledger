import Link from "next/link";
import { channelNames } from "@/lib/daily-sales";
import { won } from "@/lib/format";
import { josa } from "@/lib/daily-sales";
import { displayName, type MissingPart } from "@/lib/margin";
import { AD_WINDOW_NAMES } from "@/lib/ad-allocation";
import type { OptionAd, OptionProfit, ProductProfit, ProfitWarning } from "@/lib/profit";
import { GRADE_NAMES } from "@/lib/unit-cost";

const MISSING_NAMES: Record<MissingPart, string> = { fee: "수수료율", logistics: "개당 배송·물류비", cost: "원가" };
const num = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 1 });
const pct = (rate: number | null) => (rate === null ? "" : `${(rate * 100).toFixed(1)}%`);
const minus = (value: number) => (value === 0 ? "0원" : value < 0 ? `+${won(-value)}` : `−${won(value)}`);

function Warning({ warning }: { warning: ProfitWarning }) {
  if (warning === "loss") return <span className="profit-badge loss">적자</span>;
  if (warning === "low") return <span className="profit-badge low">마진율 10% 미만</span>;
  return null;
}

/** 광고 경고(광고 수익률이 손익분기보다 낮음 등). 옵션별 광고비가 기간 일부만 덮으면 단정하지 않는다 */
function AdWarning({ ad }: { ad: OptionAd }) {
  if ((ad.warning === "below" || ad.warning === "no_margin") && ad.partial) return <span className="profit-badge low">광고 손해 가능(일부 기간 기준)</span>;
  if (ad.warning === "below") return <span className="profit-badge loss">광고 손해</span>;
  if (ad.warning === "no_margin") return <span className="profit-badge loss">마진 없이 광고</span>;
  if (ad.warning === "no_sales") return <span className="profit-badge low">판매 없이 광고</span>;
  return null;
}

/** 광고비를 썼는데 전환매출이 0원이면 '광고 수익률 0.0%' 대신 '광고 전환매출 0원' */
const returnText = (adReturn: number | null, advertising: number | null) =>
  adReturn === null ? null : adReturn === 0 && (advertising ?? 0) > 0 ? "광고 전환매출 0원" : `광고 수익률 ${pct(adReturn)}`;

/** 카드 줄 아래 작은 광고 한 줄: 광고비 · 광고 수익률 · 광고 후 마진 */
function AdLine({ advertising, adReturn, ad }: { advertising: number | null; adReturn: number | null; ad: OptionAd }) {
  if (advertising === null || advertising === 0) return null;
  const text = returnText(adReturn, advertising);
  return <small className="profit-ad-line">
    광고비 {won(advertising)}{text && ` · ${text}${ad.window === "14d" && ad.conversionOpen ? "(집계 중)" : ""}`}
    {ad.afterAds !== null && <> · 광고 후 마진 <b className={ad.afterAds < 0 ? "loss" : undefined}>{won(ad.afterAds)}</b></>}
    {ad.partial && " · 일부 기간 기준"}
  </small>;
}

/** 옵션·상품의 광고 내역(광고비, 광고 수익률, 광고 후 마진, 손익분기 광고 수익률) */
function AdFigures({ advertising, adReturn, ad, margin }: { advertising: number | null; adReturn: number | null; ad: OptionAd; margin: number | null }) {
  if (advertising === null || advertising === 0) return null;
  const window = AD_WINDOW_NAMES[ad.window];
  const revenue = ad.window === "1d" ? ad.revenue1d : ad.revenue14d;
  return <>
    <div><dt>광고비<small> 광고를 집행한 옵션 기준{ad.partial ? ` · 일부 기간 기준(광고비 합계만 있는 날 ${ad.partialDays}일은 빠짐)` : ""}</small></dt><dd>{minus(advertising)}</dd></div>
    <div><dt>광고 수익률<small> 광고 전환매출({window}{ad.window === "14d" && ad.conversionOpen ? ", 집계 중" : ""}) {revenue === null ? "자료 없음" : won(revenue)} ÷ 광고비{ad.conversionPartial ? " · 전환매출 자료가 없는 광고비는 빼고 계산" : ""}</small></dt>
      <dd>{adReturn === null ? "—" : adReturn === 0 ? "전환매출 0원" : pct(adReturn)}</dd></div>
    <div className="margin-breakdown-total"><dt>광고 후 마진<small> 판매 마진 − 광고비</small></dt>
      <dd>{ad.afterAds === null ? <span className="margin-value margin-pending">{margin === null ? "원가·비용 입력 필요" : "—"}</span>
        : <span className={ad.afterAds < 0 ? "margin-value loss" : "margin-value"}><strong>{won(ad.afterAds)}</strong></span>}</dd></div>
    <div><dt>손익분기 광고 수익률<small> 광고비를 쓴 만큼 벌려면 광고 수익률이 이 값 이상이어야 해요</small>
      <details className="formula"><summary>계산 방법</summary><small>1 ÷ 광고 전 마진율(판매 마진 ÷ 매출)</small></details></dt>
      <dd>{ad.breakEven === null ? <small>{ad.adOnly ? "판매가 없어 계산 못 해요" : margin === null ? "원가·비용 입력 필요" : "마진율이 0% 이하라 없음"}</small> : pct(ad.breakEven)}</dd></div>
  </>;
}

function AdNote({ ad, adReturn }: { ad: OptionAd; adReturn: number | null }) {
  const notes = [];
  if (ad.partial && (ad.warning === "below" || ad.warning === "no_margin")) {
    notes.push(<p key="w" className="profit-ad-warn">일부 기간 기준으로는 광고할수록 손해로 보여요. 광고비 합계만 있는 날 {ad.partialDays}일은 상품에 안 붙어 확실하지 않아요.</p>);
  } else if (ad.warning === "no_sales") notes.push(<p key="w" className="profit-ad-warn">이 기간에 판매가 없는데 광고비가 나갔어요.</p>);
  else if (!ad.partial && ad.warning) notes.push(<WarningNote key="w" ad={ad} adReturn={adReturn} />);
  if (ad.partial) notes.push(<p key="p" className="panel-note">일부 기간 기준: 광고비 합계만 있는 날(간단 CSV 등) {ad.partialDays}일의 광고비는 상품에 붙지 않아, 광고비는 적게·광고 후 마진은 크게 보일 수 있어요.</p>);
  if (ad.window === "14d" && ad.conversionOpen) notes.push(<p key="o" className="panel-note">최근 14일 안의 광고는 14일 전환매출이 아직 쌓이는 중(집계 중)이라 광고 손해 여부를 판단하지 않았어요. 14일이 지나 보고서를 다시 올리면 확정돼요.</p>);
  return notes.length ? <>{notes}</> : null;
}

function WarningNote({ ad, adReturn }: { ad: OptionAd; adReturn: number | null }) {
  if (ad.warning === "below") {
    return <p className="profit-ad-warn">광고 수익률 {pct(adReturn)}이 손익분기 {pct(ad.breakEven)}보다 낮아요. 지금은 광고할수록 손해예요.</p>;
  }
  if (ad.warning === "no_margin") return <p className="profit-ad-warn">판매 마진이 0원 이하라 광고비를 쓰면 그만큼 손해가 커져요.</p>;
  if (ad.warning === "no_sales") return <p className="profit-ad-warn">이 기간에 판매가 없는데 광고비가 나갔어요.</p>;
  return null;
}

function Value({ margin, rate, adOnly = false }: { margin: number | null; rate: number | null; adOnly?: boolean }) {
  if (adOnly) return <span className="margin-value">판매 없음</span>;
  if (margin === null) return <span className="margin-value margin-pending">원가·비용 입력 필요</span>;
  return <span className={margin < 0 ? "margin-value loss" : "margin-value"}>
    <strong>{won(margin)}</strong>{rate !== null && <small>{pct(rate)}</small>}
  </span>;
}

function optionMeta(o: OptionProfit) {
  const grade = o.grade && o.grade !== "new" ? `등급 ${GRADE_NAMES[o.grade]}` : o.resale ? "반품 재판매" : null;
  return [o.channel && channelNames[o.channel], grade, o.tentative && "주문 기준 잠정 포함", `옵션 ${o.vendorItemId}`].filter(Boolean).join(" · ");
}

/** 옵션 한 줄의 손익 내역(열: 수량·매출·수수료·물류비·포장비·원가·마진·마진율, 광고비·광고 수익률·광고 후 마진·손익분기 광고 수익률) */
function Figures({ o }: { o: OptionProfit }) {
  const known = o.margin !== null;
  return <div className="margin-breakdown">
    <dl>
      <div><dt>수량</dt><dd>{num(o.quantity)}개</dd></div>
      <div><dt>매출</dt><dd>{won(o.revenue)}</dd></div>
      {o.pendingRevenue !== 0 && known && <div><dt>원가·비용 입력 필요 매출<small> 원가·판매비용이 없던 날(마진에서 빠짐)</small></dt><dd>{minus(o.pendingRevenue)}</dd></div>}
      {known && <>
        <div><dt>판매수수료</dt><dd>{minus(o.fee)}</dd></div>
        <div><dt>배송·물류비·포장비</dt><dd>{minus(o.logistics)}</dd></div>
        <div><dt>매입원가</dt><dd>{minus(o.cost)}</dd></div>
      </>}
      <div className="margin-breakdown-total"><dt>판매 마진<small> 광고비 빼기 전</small></dt><dd><Value margin={o.margin} rate={o.marginRate} adOnly={o.ad.adOnly} /></dd></div>
      <AdFigures advertising={o.advertising} adReturn={o.adReturn} ad={o.ad} margin={o.margin} />
    </dl>
    <AdNote ad={o.ad} adReturn={o.adReturn} />
    {!o.ad.adOnly && (o.margin === null || o.pendingRevenue !== 0) && <p className="panel-note">
      {missingText(o.missing)} 없는 판매는 0원으로 치지 않고 마진에서 뺐어요.{" "}
      <Link href={`/costs#option-${o.vendorItemId}`}>판매비용·원가 넣기</Link>
    </p>}
  </div>;
}

/** "원가가", "수수료율·개당 배송·물류비가" */
function missingText(missing: MissingPart[]) {
  const text = missing.map((part) => MISSING_NAMES[part]).join("·") || "판매비용·원가";
  return text + josa(text, "이/가");
}

function optionTitle(o: OptionProfit, productName: string) {
  if (o.name && o.name !== productName) return displayName(o.name);
  if (o.ad.adOnly) return `옵션 ${o.vendorItemId}`;
  return !o.resale && (o.grade ?? "new") === "new" ? `${productName} (기본 옵션)` : `옵션 ${o.vendorItemId}`;
}

function OptionRow({ o, title, single = false }: { o: OptionProfit; title: string; single?: boolean }) {
  const state = o.margin === null ? " pending" : o.warning === "loss" ? " loss-row" : "";
  return <details className={`margin-row${state}`}>
    <summary>
      <span className="margin-row-main">
        <strong>{title}</strong>
        <small>{optionMeta(o)}</small>
        <span className="margin-row-sales">{o.ad.adOnly ? "판매 없음" : `${num(o.quantity)}개 · ${won(o.revenue)}`} <Warning warning={o.warning} /> <AdWarning ad={o.ad} /></span>
        {o.margin !== null && o.pendingRevenue !== 0 && <small className="profit-partial">마진은 일부: 원가·비용 입력 필요 매출 {won(o.pendingRevenue)} 뺌</small>}
        <AdLine advertising={o.advertising} adReturn={o.adReturn} ad={o.ad} />
        {single && !o.ad.adOnly && <BreakEvenLine advertising={o.advertising} ad={o.ad} />}
      </span>
      {o.ad.adOnly ? <span className="margin-value loss"><strong>{won(o.ad.afterAds ?? 0)}</strong><small>광고 후</small></span>
        : <Value margin={o.margin} rate={o.marginRate} />}
    </summary>
    <Figures o={o} />
  </details>;
}

/** 카드 줄의 손익분기 광고 수익률(상품 묶음과 옵션 하나짜리 상품 모두 같은 모양) */
function BreakEvenLine({ advertising, ad }: { advertising: number | null; ad: OptionAd }) {
  if (advertising === null || advertising <= 0) return null;
  return <small>손익분기 광고 수익률 {ad.breakEven === null ? "없음" : pct(ad.breakEven)}</small>;
}

/** 상품별 손익 카드: 상품 → 옵션(등급) 펼쳐 보기. 휴대폰에서 표 대신 카드 줄. */
export default function ProfitItems({ products }: { products: ProductProfit[] }) {
  return <ul className="margin-groups profit-products" aria-label="상품별 손익">
    {products.map((p) => <li key={p.key} className={`margin-group${p.warning === "loss" ? " loss-group" : ""}`}>
      {p.options.length === 1
        ? <OptionRow o={p.options[0]} title={displayName(p.name)} single />
        : <details className="profit-group">
          <summary className="margin-group-head">
            <span className="margin-row-main">
              <strong>{displayName(p.name)}</strong>
              <small>옵션 {p.options.length}개{p.sku ? ` · 재고 상품 ${p.sku}` : ""}{p.pendingCount ? ` · 원가·비용 입력 필요 ${p.pendingCount}개` : ""} · 눌러서 옵션 보기</small>
              <span className="margin-row-sales">{num(p.quantity)}개 · {won(p.revenue)} <Warning warning={p.warning} /> <AdWarning ad={p.ad} /></span>
              {p.margin !== null && p.pendingRevenue !== 0 && <small className="profit-partial">마진은 일부: 원가·비용 입력 필요 매출 {won(p.pendingRevenue)} 뺌</small>}
              <AdLine advertising={p.advertising} adReturn={p.adReturn} ad={p.ad} />
              <BreakEvenLine advertising={p.advertising} ad={p.ad} />
            </span>
            <Value margin={p.margin} rate={p.marginRate} />
          </summary>
          {p.options.map((o) => <OptionRow key={o.key} o={o} title={optionTitle(o, p.name)} />)}
        </details>}
    </li>)}
  </ul>;
}
