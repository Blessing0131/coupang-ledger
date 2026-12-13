"use client";

import { useState } from "react";
import Link from "next/link";
import { StockField } from "@/components/StockForm";
import { LOCATION_NAMES, marginAtCost, type Channel, type StockOption } from "@/lib/stock";
import { GRADE_NAMES, RATE_SOURCE_NAMES, type AppliedRate } from "@/lib/unit-cost";
import { unitWon } from "@/lib/format";

/** 옵션의 오늘 판매비용(판매비용 화면의 option_cost_rules + 쿠팡 수수료율, lib/selling-costs.ts 의 sellingCostOn) */
export type OptionSelling = {
  /** 판매수수료율(%, 부가세 별도). 모르면 null */ feePct: number | null;
  /** 개당 물류비 + 포장비(원, 부가세 포함). 물류비를 모르면 null */ perUnitWon: number | null;
  from: string | null;
};

type Props = {
  rate: AppliedRate & { today: string };
  options: StockOption[];
  selling: Record<string, OptionSelling>;
  average: { won: number; effectiveFrom: string } | null;
  actual: Record<Channel, { unit: number | null; known: number; missing: number }>;
  recent?: { id: string; cny: number; fee: number; shipping: number };
};

const VAT = 1.1;
const money = (value: number | null) => value === null ? "자료 없음" : unitWon(Math.round(value));
const optionLabel = (o: StockOption) =>
  `${LOCATION_NAMES[o.channel]}${o.grade && o.grade !== "new" ? ` · ${GRADE_NAMES[o.grade]}` : ""} · ${o.vendor_item_id}`;

export default function MarginComparison({ rate, options, selling, average, actual, recent }: Props) {
  const [optionId, setOptionId] = useState(options[0]?.vendor_item_id ?? "domestic");
  const option = options.find((o) => o.vendor_item_id === optionId);
  const location = option?.channel ?? (optionId === "growth" ? "growth" : "domestic");
  const key = `${option?.vendor_item_id ?? location}:${recent?.id ?? ""}`;
  return <>
    <StockField label="비교할 판매방식·옵션">
      <select value={optionId} onChange={(event) => setOptionId(event.target.value)}>
        {options.length ? options.map((o) => (
          <option value={o.vendor_item_id} key={o.vendor_item_id}>{optionLabel(o)}</option>
        )) : <><option value="domestic">{LOCATION_NAMES.domestic}</option><option value="growth">{LOCATION_NAMES.growth}</option></>}
      </select>
    </StockField>
    <PriceScenario key={key} rate={rate} option={option} selling={option ? selling[option.vendor_item_id] : undefined}
      average={average} existing={actual[location]} recent={recent} />
  </>;
}

function PriceScenario({ rate, option, selling, average, existing, recent }: {
  rate: Props["rate"]; option?: StockOption; selling?: OptionSelling; average: Props["average"];
  existing: Props["actual"][Channel]; recent: Props["recent"];
}) {
  const [price, setPrice] = useState(option?.sale_price_won?.toString() ?? "");
  const [fee, setFee] = useState(selling?.feePct?.toString() ?? "");
  const [perUnit, setPerUnit] = useState(selling?.perUnitWon == null ? "" : Math.round(selling.perUnitWon).toString());
  const [cny, setCny] = useState(recent?.cny.toString() ?? "");
  const [fxOverride, setFx] = useState<string | null>(null);
  const fx = fxOverride ?? rate.rate?.toString() ?? "";
  const [purchaseFee, setPurchaseFee] = useState(recent?.fee.toFixed(2) ?? "0");
  const [shipping, setShipping] = useState(recent?.shipping.toFixed(2) ?? "0");
  const priceValid = +price > 0 && fee !== "" && +fee >= 0 && +fee <= 100 && perUnit !== "" && +perUnit >= 0;
  const costValid = cny !== "" && +cny >= 0 && +fx > 0 && purchaseFee !== "" && +purchaseFee >= 0 && shipping !== "" && +shipping >= 0;
  const projected = costValid ? +cny * +fx + +purchaseFee + +shipping : null;
  // 판매수수료는 부가세 별도 비율이므로 부가세를 더한다(판매비용 화면·일별 마진과 같은 기준, 금액은 부가세 포함).
  const result = (unit: number | null) => priceValid ? marginAtCost(+price, +fee * VAT, +perUnit, unit) : null;
  const rows: [string, number | null][] = [
    [`기존 재고 (${existing.known}개)`, existing.unit],
    [average ? `확정 매입 평균 (${average.effectiveFrom}부터)` : "확정 매입 평균", average?.won ?? null],
    ["다음 매입 가정", projected],
  ];
  const oldResult = result(average?.won ?? existing.unit);
  const newResult = result(projected);
  return <>
    <p className="panel-note">{rate.rate !== null
      ? `오늘(${rate.today}) 적용 환율 ${rate.rate}원/위안 · ${RATE_SOURCE_NAMES[rate.source!]}`
        + (rate.source === "market" && rate.rateDay !== rate.today ? ` (${rate.rateDay} 기준)` : "")
      : "오늘 적용 환율이 없어요. 아래 일별 환율에서 넣으면 예상 마진을 볼 수 있어요."}</p>
    {option && (!selling || selling.feePct === null || selling.perUnitWon === null) && <p className="panel-note">
      이 옵션의 판매비용이 다 들어 있지 않아요. <Link href="/costs">판매비용</Link> 화면에서 넣으면 자동으로 채워져요.
    </p>}
    {selling?.from && <p className="panel-note">판매비용은 판매비용 화면의 값이에요({selling.from === "2000-01-01" ? "모든 기간" : `${selling.from}부터`}). 여기서 바꾼 값은 비교에만 쓰고 저장하지 않아요.</p>}
    <div className="stock-grid">
      {([
        ["판매가 (원)", price, setPrice, "1", "1", undefined],
        ["판매수수료율 (%, 부가세 별도)", fee, setFee, "0", "0.01", "100"],
        ["개당 배송·물류비+포장비 (원, 부가세 포함)", perUnit, setPerUnit, "0", "1", undefined],
        ["재매입 위안 단가", cny, setCny, "0", "0.0001", undefined],
        ["가정 환율 (원/위안)", fx, setFx, "0.0001", "0.0001", undefined],
        ["개당 구매수수료 (원)", purchaseFee, setPurchaseFee, "0", "0.01", undefined],
        ["개당 운임·기타 입고비 (원)", shipping, setShipping, "0", "0.01", undefined],
      ] as const).map(([label, value, setter, min, step, max]) => (
        <StockField key={label} label={label}>
          <input type="number" min={min} max={max} step={step} value={value}
            onChange={(event) => setter(event.target.value)} />
        </StockField>
      ))}
    </div>
    <div className="stock-table-wrap card-rows-wrap" aria-live="polite">
      <table className="stock-table card-rows">
        <thead><tr><th>기준</th><th>개당 입고원가</th><th>개당 마진</th><th>마진율</th></tr></thead>
        <tbody>{rows.map(([label, unit]) => {
          const r = result(unit);
          return <tr key={label}><th scope="row">{label}</th>
            <td data-label="개당 입고원가"><span>{money(unit)}</span></td>
            <td data-label="개당 마진"><span>{money(r?.profit ?? null)}</span></td>
            <td data-label="마진율"><span>{r ? `${r.margin.toFixed(1)}%` : "—"}</span></td></tr>;
        })}</tbody>
      </table>
    </div>
    {oldResult && newResult && <p className="panel-note">다음 매입 가정은 {average ? "확정 매입 평균" : "기존 재고"}보다 마진율이 {(newResult.margin - oldResult.margin).toFixed(1)}%p {newResult.margin >= oldResult.margin ? "높아요" : "낮아요"}.</p>}
    <p className="panel-note">가정 환율을 바꿔도 이미 확정한 매입 원가와 지난 마진은 바뀌지 않아요.</p>
    {existing.missing > 0 && <p className="panel-note">이 위치에서 원가 확정 대기 중인 {existing.missing}개가 있어요.</p>}
  </>;
}
