"use client";

import { useActionState, useMemo, useRef, useState, type FormEvent } from "react";
import { StockField } from "@/components/StockForm";
import type { FormState } from "@/app/actions";
import { won } from "@/lib/format";
import { parseNamhaeWorkbook, SOURCE_NAMES, type DraftLine, type NamhaeSheetResult } from "@/lib/namhae-format";
import type { StockProduct } from "@/lib/stock";
import { createNamhaePurchase, saveNamhaeLink } from "./namhae-actions";

export type OpenNamhaeOrder = { orderNo: string; status: string; orderedOn: string | null; lines: DraftLine[] };

type Draft = { source: "namhae" | "excel"; orderNo: string | null; orderedOn: string | null; lines: DraftLine[] };

/** 남해운송 주문(PC 프로그램이 가져온 것) 또는 남해운송 엑셀에서 매입 초안을 만든다. */
export default function NamhaePurchase({ orders, products, links, today }: {
  orders: OpenNamhaeOrder[]; products: StockProduct[]; links: Record<string, string>; today: string;
}) {
  const [mode, setMode] = useState<"order" | "excel">(orders.length ? "order" : "excel");
  const [orderNo, setOrderNo] = useState(orders[0]?.orderNo ?? "");
  const [sheet, setSheet] = useState<NamhaeSheetResult | null>(null);
  const [sheetOrder, setSheetOrder] = useState("");
  const [reading, setReading] = useState(false);
  // 저장하면 화면이 새로 그려져 그 주문이 목록에서 빠진다. 저장 결과는 여기 남겨 보여 준다.
  const [saved, setSaved] = useState<string | null>(null);
  const order = orders.find((o) => o.orderNo === orderNo) ?? orders[0];

  async function readExcel(event: FormEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    setSheet(null);
    setSaved(null);
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name) || file.size > 10_000_000) {
      setSheet({ ok: false, message: "10MB 이하의 엑셀(.xlsx) 파일을 골라 주세요. 예전 .xls 파일은 엑셀에서 '다른 이름으로 저장 → .xlsx'로 바꿔 주세요.", headers: [] });
      return;
    }
    setReading(true);
    try {
      const readXlsxFile = (await import("read-excel-file/browser")).default;
      const result = parseNamhaeWorkbook(await readXlsxFile(await file.arrayBuffer()));
      setSheet(result);
      setSheetOrder(result.ok ? result.orders[0] ?? "" : "");
    } catch {
      setSheet({ ok: false, message: "엑셀 파일을 읽지 못했어요. 남해운송에서 받은 파일을 그대로 올려 주세요.", headers: [] });
    } finally {
      setReading(false);
    }
  }

  const draft: Draft | null = mode === "order"
    ? (order ? { source: "namhae", orderNo: order.orderNo, orderedOn: order.orderedOn, lines: order.lines } : null)
    : sheet?.ok ? {
      source: "excel",
      orderNo: orders.some((o) => o.orderNo === sheetOrder) ? sheetOrder : null,
      orderedOn: null,
      lines: sheet.lines.filter((l) => !sheetOrder || sheet.orders.length < 2 || l.orderNo === sheetOrder),
    } : null;

  return <div className="namhae-purchase">
    <fieldset className="namhae-mode">
      <legend className="sr-only">어디서 가져올까요</legend>
      <label><input type="radio" name="namhae-mode" checked={mode === "order"} onChange={() => setMode("order")} /> 남해운송 주문에서</label>
      <label><input type="radio" name="namhae-mode" checked={mode === "excel"} onChange={() => setMode("excel")} /> 남해운송 엑셀에서</label>
    </fieldset>

    {saved && <p className="form-ok namhae-saved" role="status">{saved}</p>}
    {mode === "order" && (orders.length === 0
      ? <p className="panel-note">매입으로 만들 남해운송 주문이 없어요. PC 프로그램 설정 → 남해운송에 주문번호를 넣으면 여기에 나와요.</p>
      : <StockField label="남해운송 주문">
        <select value={order?.orderNo ?? ""} onChange={(e) => { setOrderNo(e.target.value); setSaved(null); }}>
          {orders.map((o) => <option key={o.orderNo} value={o.orderNo}>{o.orderNo} · {o.status || "상태 없음"} · 상품 {o.lines.length}개</option>)}
        </select>
      </StockField>)}

    {mode === "excel" && <div className="namhae-excel">
      <StockField label="남해운송 엑셀 (주문 엑셀 또는 엑셀대량등록 양식)">
        <input type="file" accept=".xlsx" onChange={readExcel} />
      </StockField>
      <p className="panel-note">남해운송 자료에 수량·단가가 없을 때 써요. 받는 사람 이름·연락처·주소·통관번호 칸은 읽지 않고, 파일은 장부 서버로 보내지 않아요(매입 줄만 저장).</p>
      {reading && <p role="status">엑셀을 읽는 중…</p>}
      {sheet && !sheet.ok && <p className="form-error" role="alert">{sheet.message}</p>}
      {sheet?.ok && <div className="namhae-sheet-info" role="status">
        <p>상품 {sheet.lines.length}줄을 읽었어요. 읽은 칸: {Object.values(sheet.columns).join(", ")}</p>
        {sheet.ignoredPrivate.length > 0 && <p className="panel-note">개인정보라 읽지 않은 칸: {sheet.ignoredPrivate.join(", ")}</p>}
        {sheet.unknownHeaders.length > 0 && <p className="panel-note">쓰지 않은 칸: {sheet.unknownHeaders.join(", ")}</p>}
        {sheet.orders.length > 1 && <StockField label="엑셀 안의 주문번호">
          <select value={sheetOrder} onChange={(e) => setSheetOrder(e.target.value)}>
            {sheet.orders.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </StockField>}
        {sheetOrder && !orders.some((o) => o.orderNo === sheetOrder) && <p className="panel-note">
          주문번호 {sheetOrder}: PC 프로그램이 가져온 주문이 아니거나 이미 매입으로 만든 주문이라 주문 연결 없이 매입을 만들어요.</p>}
      </div>}
    </div>}

    {draft && (draft.lines.length
      ? <DraftForm key={`${draft.source}:${draft.orderNo}:${draft.lines.length}:${draft.lines[0]?.key}`} draft={draft}
        products={products} links={links} today={today} onSaved={(message) => { setSaved(message); setSheet(null); }} />
      : <p className="panel-note">이 자료에는 상품 줄이 없어요.</p>)}
  </div>;
}

type LineState = { use: boolean; sku: string; link: boolean; qty: string; cny: string };

function DraftForm({ draft, products, links, today, onSaved }: {
  draft: Draft; products: StockProduct[]; links: Record<string, string>; today: string; onSaved: (message: string) => void;
}) {
  const requestId = useRef<string | null>(null);
  const [lines, setLines] = useState<LineState[]>(() => draft.lines.map((l) => ({
    use: true, sku: links[l.key] ?? "", link: !links[l.key], qty: l.quantity === null ? "" : String(l.quantity), cny: l.unitCny ?? "",
  })));
  const [rate, setRate] = useState("");
  const [goods, setGoods] = useState("");
  const [state, action, pending] = useActionState<FormState, FormData>(async (previous, form) => {
    try {
      requestId.current ??= crypto.randomUUID();
      form.set("request_id", requestId.current);
      const result = await createNamhaePurchase(previous, form);
      if (result?.ok) {
        requestId.current = null;
        onSaved(result.message);
      }
      return result;
    } catch {
      return { ok: false, message: "응답을 받지 못했어요. 같은 내용으로 다시 눌러 주세요." };
    }
  }, null);
  const update = (index: number, patch: Partial<LineState>) => setLines(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  const cnyTotal = useMemo(() => lines.reduce((sum, l) => sum + (l.use && Number(l.qty) > 0 && Number(l.cny) >= 0 ? Number(l.qty) * Number(l.cny) : 0), 0), [lines]);
  const computedGoods = Number(rate) > 0 ? Math.round(cnyTotal * Number(rate)) : null;
  const fromNamhae = draft.source === "namhae" ? "남해운송 자료" : "남해운송 엑셀";

  if (!products.length) return <p className="panel-note">먼저 재고 화면에서 재고 상품(내부 상품코드)을 등록해 주세요.</p>;

  return <form action={action} className="stock-form namhae-draft">
    <input type="hidden" name="line_count" value={draft.lines.length} />
    <input type="hidden" name="namhae" value={draft.orderNo ?? ""} />
    <div className="stock-grid">
      <StockField label="공급처"><input name="supplier" required maxLength={150} defaultValue={draft.orderNo ? `남해운송 ${draft.orderNo}` : "남해운송"} /></StockField>
      <StockField label="매입일"><input name="purchase_on" type="date" max={today} defaultValue={draft.orderedOn && draft.orderedOn <= today ? draft.orderedOn : today} required /></StockField>
      <StockField label="1차 결제일"><input name="paid_on" type="date" max={today} defaultValue={today} required /></StockField>
      <StockField label="예치금 충전일 (선택)"><input name="deposit_on" type="date" max={today} /></StockField>
      <StockField label="실제 적용환율 (원/위안)"><input name="rate" type="number" min="0.0001" step="0.0001" required value={rate} onChange={(e) => setRate(e.target.value)} /></StockField>
      <StockField label="실제 상품대금 (원)"><input name="goods" type="number" min="0" step="1" required value={goods} onChange={(e) => setGoods(e.target.value)} /></StockField>
      <StockField label="구매수수료 (원)"><input name="fee" type="number" min="0" step="1" defaultValue={0} required /></StockField>
    </div>
    <p className="panel-note">
      위안 합계 {cnyTotal.toLocaleString("ko-KR", { maximumFractionDigits: 4 })}위안
      {computedGoods !== null && <> × 환율 = {won(computedGoods)} <button type="button" className="link-button" onClick={() => setGoods(String(computedGoods))}>상품대금에 넣기</button></>}
      {draft.orderNo ? ` · 남해운송 주문 ${draft.orderNo}에 연결돼요.` : " · 남해운송 주문 연결 없이 만들어요."}
    </p>
    <ul className="namhae-lines">
      {draft.lines.map((line, index) => {
        const value = lines[index];
        const linked = links[line.key];
        return <li key={index} className={value.use ? "namhae-line" : "namhae-line namhae-line-off"}>
          <input type="hidden" name={`l${index}_key`} value={line.key} />
          <input type="hidden" name={`l${index}_pro`} value={line.proNo ?? ""} />
          <input type="hidden" name={`l${index}_order`} value={line.orderNo ?? draft.orderNo ?? ""} />
          <input type="hidden" name={`l${index}_name`} value={line.name} />
          <input type="hidden" name={`l${index}_qty_src`} value={line.quantityFrom ?? ""} />
          <input type="hidden" name={`l${index}_qty_orig`} value={line.quantity ?? ""} />
          <input type="hidden" name={`l${index}_cny_src`} value={line.priceFrom ?? ""} />
          <input type="hidden" name={`l${index}_cny_orig`} value={line.unitCny ?? ""} />
          <label className="namhae-line-head">
            <input type="checkbox" name={`l${index}_use`} checked={value.use} onChange={(e) => update(index, { use: e.target.checked })} />
            <span><strong>{line.name}</strong>{line.option && ` · ${line.option}`}
              {line.status && <small className="namhae-status"> 남해 상태: {line.status}</small>}</span>
          </label>
          {value.use && <div className="stock-grid">
            <StockField label={linked ? "재고 상품 (연결됨)" : "재고 상품"}>
              <select name={`l${index}_sku`} value={value.sku} required onChange={(e) => update(index, { sku: e.target.value })}>
                <option value="">골라 주세요</option>
                {products.map((p) => <option key={p.sku} value={p.sku}>{p.name} · {p.sku}</option>)}
              </select>
            </StockField>
            <StockField label="수량">
              <input name={`l${index}_qty`} type="number" min={1} step={1} required value={value.qty} onChange={(e) => update(index, { qty: e.target.value })} />
              <SourceTag from={line.quantityFrom} changed={line.quantity !== null && Number(value.qty) !== line.quantity} label={fromNamhae} />
            </StockField>
            <StockField label="위안 단가">
              <input name={`l${index}_cny`} type="number" min={0} step="0.0001" required value={value.cny} onChange={(e) => update(index, { cny: e.target.value })} />
              <SourceTag from={line.priceFrom} changed={line.unitCny !== null && Number(value.cny) !== Number(line.unitCny)} label={fromNamhae} />
            </StockField>
            {line.key && value.sku && value.sku !== linked && <label className="check-label namhae-link-check">
              <input type="checkbox" name={`l${index}_link`} checked={value.link} onChange={(e) => update(index, { link: e.target.checked })} />
              다음에도 이 상품으로 연결
            </label>}
          </div>}
        </li>;
      })}
    </ul>
    <div className="stock-submit">
      <button type="submit" disabled={pending}>{pending ? "저장 중…" : "매입 만들기"}</button>
      {state && <p role="status" className={state.ok ? "form-ok" : "form-error"}>{state.message}</p>}
    </div>
  </form>;
}

function SourceTag({ from, changed, label }: { from: DraftLine["quantityFrom"] | DraftLine["priceFrom"]; changed: boolean; label: string }) {
  if (!from) return <small className="namhae-typed">남해운송 자료에 없어서 직접 입력</small>;
  if (changed) return <small className="namhae-typed">직접 고침 ({label} 값과 다름)</small>;
  return <small className="namhae-from">{SOURCE_NAMES[from]}</small>;
}

/** 재고 상품과 연결 안 된 남해운송 상품 하나를 연결한다. */
export function NamhaeLinkForm({ productKey, name, products }: { productKey: string; name: string; products: StockProduct[] }) {
  const [state, action, pending] = useActionState(saveNamhaeLink, null);
  return <form action={action} className="namhae-link-form">
    <input type="hidden" name="product_code" value={productKey} />
    <input type="hidden" name="memo" value={name} />
    <select name="sku" required defaultValue="" aria-label={`${name} 재고 상품`}>
      <option value="">재고 상품 고르기</option>
      {products.map((p) => <option key={p.sku} value={p.sku}>{p.name} · {p.sku}</option>)}
    </select>
    <button type="submit" disabled={pending}>{pending ? "저장 중…" : "연결"}</button>
    {state && <p role="status" className={state.ok ? "form-ok" : "form-error"}>{state.message}</p>}
  </form>;
}
