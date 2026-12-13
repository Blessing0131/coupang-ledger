import Link from "next/link";
import { channelNames } from "@/lib/daily-sales";
import type { OrderChannel } from "@/lib/daily-reports";
import { won } from "@/lib/format";
import { displayName, vatAmount, type MarginRow, type MarginSort, type MissingPart, type ProductGroup } from "@/lib/margin";
import { GRADE_NAMES } from "@/lib/unit-cost";

type Item = { vendorItemId: string; name: string; productName?: string; channel?: OrderChannel; amount: number; quantity: number;
  origin: "wing" | "order"; cancelAmount?: number; cancelQuantity?: number };

const MISSING_NAMES: Record<MissingPart, string> = { fee: "수수료율", logistics: "개당 배송·물류비", cost: "원가" };
const num = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 1 });
const pct = (rate: number | null) => (rate === null ? "" : `${(rate * 100).toFixed(1)}%`);
const shortDate = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const flags = (tentative: boolean, partial: boolean) => [tentative && "잠정", partial && "일부"].filter(Boolean).join("·");
const hasCancel = (row: Item) => (row.cancelAmount ?? 0) !== 0 || (row.cancelQuantity ?? 0) !== 0;
const minus = (value: number) => (value === 0 ? "0원" : value < 0 ? `+${won(-value)}` : `−${won(value)}`);

function Value({ margin, rate, partial = false, tentative = false }: { margin: number | null; rate: number | null; partial?: boolean; tentative?: boolean }) {
  if (margin === null) return <span className="margin-value margin-pending">원가·비용 입력 필요</span>;
  return <span className={margin < 0 ? "margin-value loss" : "margin-value"}>
    <strong>{won(margin)}{(partial || tentative) && <em className="margin-flag">{flags(tentative, partial)}</em>}</strong>
    {rate !== null && <small>{partial ? `계산된 상품 기준 ${pct(rate)}` : pct(rate)}</small>}
  </span>;
}

function meta(row: MarginRow<Item>) {
  const grade = row.grade && row.grade !== "new" ? `반품 재판매 등급 ${GRADE_NAMES[row.grade]}` : row.resale ? "반품 재판매" : null;
  return [row.channel && channelNames[row.channel], grade, row.origin === "order" ? "주문 기준 잠정" : "Wing", `옵션 ${row.vendorItemId}`]
    .filter(Boolean).join(" · ");
}

function Breakdown({ row }: { row: MarginRow<Item> }) {
  const b = row.breakdown;
  const qty = `${num(b.quantity)}개`;
  return <div className="margin-breakdown">
    <dl>
      <div><dt>매출</dt><dd>{won(row.revenue)}</dd></div>
      <div><dt>수수료{b.feePct !== null && <small> {num(b.feePct)}% × 1.1(부가세), {row.feeSource === "manual" ? "직접 입력" : "쿠팡 자료"}</small>}</dt>
        <dd>{row.fee === null ? <b className="cost-missing">수수료율 없음</b> : minus(row.fee)}</dd></div>
      <div><dt>배송·물류비{b.logisticsPerUnit !== null && <small> 개당 배송·물류비 {num(b.logisticsPerUnit)}원 × {qty}{b.logisticsVatAdded ? " × 1.1(부가세)" : ""}</small>}</dt>
        <dd>{row.logistics === null ? <b className="cost-missing">개당 배송·물류비 없음</b> : minus(row.logistics)}</dd></div>
      {row.packing !== 0 && <div><dt>포장비<small> 개당 {num(b.packingPerUnit)}원 × {qty}</small></dt><dd>{minus(row.packing)}</dd></div>}
      <div><dt>원가{b.unitCost !== null && <small> 개당 {num(b.unitCost)}원 × {qty}, {row.costSource === "stock_first"
        ? `첫 확정 매입 원가(소급)${b.sku ? ` ${b.sku}` : ""}${b.costFrom ? ` ${shortDate(b.costFrom)} 확정분` : ""}`
        : row.costSource === "stock_avg"
        ? `매입 평균${b.sku ? ` ${b.sku}` : ""}${b.costFrom ? ` ${shortDate(b.costFrom)} 확정분부터` : ""}`
        : `직접 입력${b.costFrom && b.costFrom !== "2000-01-01" ? ` ${shortDate(b.costFrom)}부터` : ""}`}</small>}</dt>
        <dd>{row.cost === null ? <b className="cost-missing">{row.costWaiting === "purchase" ? "매입 원가 확정 전" : "원가 없음"}</b> : minus(row.cost)}</dd></div>
      <div className="margin-breakdown-total"><dt>마진</dt><dd><Value margin={row.margin} rate={row.marginRate} /></dd></div>
    </dl>
    {row.margin === null && <p className="panel-note">
      {row.missing.map((part) => part === "cost" && row.costWaiting === "purchase" ? "매입 원가 확정 전" : `${MISSING_NAMES[part]} 없음`).join(" · ")}
      {" "}— 마진을 0원으로 치지 않고 합계에서 뺐어요.{" "}
      {row.missing.some((part) => part !== "cost" || row.costWaiting !== "purchase")
        && <Link href={`/costs#option-${row.vendorItemId}`}>판매비용·원가 넣기</Link>}
      {row.costWaiting === "purchase" && <>{" "}<Link href="/purchases">재고 상품 {b.sku}의 매입 원가 확정하기</Link></>}
    </p>}
    {b.vat === "ex" && <p className="panel-note">부가세 제외 보기: 금액을 1.1로 나눈 어림값이에요.</p>}
  </div>;
}

type RowAd = { amount: number; adReturn: number | null; open?: boolean };

function Row({ row, title, option, ad }: { row: MarginRow<Item>; title: string; option?: string; ad?: RowAd }) {
  const state = row.margin === null ? " pending" : row.margin < 0 ? " loss-row" : "";
  return <details className={`margin-row${state}`}>
    <summary>
      <span className="margin-row-main">
        <strong>{title}</strong>
        {option && <span className="margin-row-option">{option}</span>}
        <small>{meta(row)}</small>
        {hasCancel(row) && <small>취소 {num(row.cancelQuantity ?? 0)}개 · {won(vatAmount(row.cancelAmount ?? 0, row.breakdown.vat))} (취소 반영 여부 확인 전)</small>}
        <span className="margin-row-sales">{num(row.quantity)}개 · {won(row.revenue)}</span>
        {ad && ad.amount !== 0 && <small className="margin-row-ad">광고비 {won(ad.amount)}{ad.adReturn !== null && (ad.adReturn === 0 && ad.amount > 0
          ? ` · 광고 전환매출 0원${ad.open ? "(14일 집계 중)" : ""}`
          : ` · 광고 수익률 ${pct(ad.adReturn)}${ad.open ? "(14일 집계 중)" : ""}`)} (참고, 마진에서 빼지 않음)</small>}
      </span>
      <Value margin={row.margin} rate={row.marginRate} />
    </summary>
    <Breakdown row={row} />
  </details>;
}

/** 날짜를 누르면 보이는 상품별 마진. 같은 재고 상품의 등급 옵션은 한 상품 아래로 묶는다. 줄을 누르면 내역이 펼쳐진다. */
export default function MarginItems({ groups, sort, sortHref, totals, ads = {} }: {
  groups: ProductGroup<Item>[]; sort: MarginSort; sortHref: (sort: MarginSort) => string;
  /** '판매방식|옵션ID' 줄별 그날 광고비(광고집행 옵션 기준, 보여 주기만) */
  ads?: Record<string, RowAd>;
  totals: { quantity: number | null; revenue: number | null; margin: number | null; partial: boolean; tentative: boolean };
}) {
  const sold = groups.map((g) => ({ ...g, rows: g.rows.filter((r) => !(r.quantity === 0 && r.amount === 0) || hasCancel(r)) })).filter((g) => g.rows.length);
  const idle = groups.reduce((n, g) => n + g.rows.length, 0) - sold.reduce((n, g) => n + g.rows.length, 0);
  return <div className="margin-items">
    <nav className="margin-sort" aria-label="정렬">
      <span>정렬</span>
      <Link href={sortHref("margin")} aria-current={sort === "margin" ? "true" : undefined}>마진액 낮은 순</Link>
      <Link href={sortHref("revenue")} aria-current={sort === "revenue" ? "true" : undefined}>매출 높은 순</Link>
    </nav>
    <p className="margin-help">줄을 누르면 매출에서 무엇을 뺐는지 보여요. 광고비는 상품별로 빼지 않고 그날 합계에서만 빼요(상품 줄의 광고비는 참고용).</p>
    <ul className="margin-groups" aria-label="상품별 마진">
      {sold.map((group) => <li key={group.key} className="margin-group">
        {group.rows.length === 1
          ? <Row row={group.rows[0]} title={displayName(group.name)} ad={ads[`${group.rows[0].channel ?? ""}|${group.rows[0].vendorItemId}`]}
            option={group.rows[0].name && group.rows[0].name !== group.name ? displayName(group.rows[0].name) : undefined} />
          : <>
            <div className="margin-group-head">
              <span className="margin-row-main">
                <strong>{displayName(group.name)}</strong>
                <small>옵션 {group.rows.length}개{group.sku ? ` · 재고 상품 ${group.sku}` : ""}{group.pendingCount ? ` · 원가·비용 입력 필요 ${group.pendingCount}개` : ""}</small>
                <span className="margin-row-sales">{num(group.quantity)}개 · {won(group.revenue)}</span>
              </span>
              <Value margin={group.margin} rate={group.marginRate} partial={group.partial} />
            </div>
            {group.rows.map((row) => <Row key={`${row.channel ?? ""}|${row.vendorItemId}`} row={row} ad={ads[`${row.channel ?? ""}|${row.vendorItemId}`]}
              title={row.name && row.name !== group.name ? displayName(row.name) : row.resale ? `옵션 ${row.vendorItemId}` : "새상품"} />)}
          </>}
      </li>)}
    </ul>
    {idle > 0 && <p className="panel-note">판매가 없는 옵션 {idle}개는 숨겼어요.</p>}
    <dl className="margin-total">
      <div><dt>합계</dt><dd>{totals.quantity === null ? "—" : `${num(totals.quantity)}개`} · {totals.revenue === null ? "—" : won(totals.revenue)}</dd></div>
      <div><dt>판매 마진{(totals.partial || totals.tentative) && ` (${flags(totals.tentative, totals.partial)})`}</dt>
        <dd><Value margin={totals.margin} rate={null} /></dd></div>
    </dl>
  </div>;
}
