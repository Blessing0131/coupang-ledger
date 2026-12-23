import { costedSales, netOrders, type RawLedger } from "./ledger-core.ts";
import { dailySales, type SalesDay } from "./daily-sales.ts";
import { sellingCostOn, sellingCostWon, type CostRule, type FeeRate } from "./selling-costs.ts";
import type { SyncRun } from "./data";
import type { OrderChannel } from "./daily-reports";

export type ClosingInput = { pcUpdated?:string; confirmedAd?:number; raw: RawLedger; days: SalesDay[]; rules: CostRule[]; rates: FeeRate[] };
const channels = ["seller","growth"] as const;
const sum = <T>(items:T[], value:(item:T)=>number) => items.reduce((total,item)=>total+value(item),0);
const complete = (values:(number|null)[]) =>
  values.length && values.every(v=>v!==null) ? sum(values, v=>v!) : null;

export function missingCoverage(sections:SyncRun["sections"],start:string,end:string) {
  const required = {orders:"판매자배송 주문",claims:"반품",cancels:"취소",rocket_growth_orders:"로켓그로스 주문",sales:"매출"};
  return Object.entries(required).filter(([name])=>{
    const part=sections?.[name];
    return !part?.coverage?.some(([a,b])=>a<=start && end<=b)
      || part.failed.some(([a,b])=>a<=end && start<=b);
  }).map(([,label])=>label);
}

export function closeMonth(month:string, today:string, input:ClosingInput) {
  if (!/^\d{4}-(0[1-9]|1[012])$/.test(month) || month>=today.slice(0,7)) throw Error("지난달까지 대조할 수 있어요.");
  const {raw,days,rules,rates} = input;
  const [year,m] = month.split("-").map(Number);
  if (days.length!==new Date(Date.UTC(year,m,0)).getUTCDate() ||
      days.some((d,i)=>d.date!==month+"-"+String(i+1).padStart(2,"0"))) throw Error("한 달 전체를 선택해 주세요.");
  const {orders,unmatched} = netOrders(raw);
  const channelOf = (source?:string) => source?.includes("rocket_growth") ? "growth" : "seller";
  const sales = costedSales(raw);
  const costLinks = new Map(raw.inventory_sale_costs?.map(link=>[link.sale_key,link.quantity]));
  const linkedSales = new Map<string,typeof sales>();
  for (const sale of sales) {
    if (!sale.sale_key || sale.qty<=0 || Number(costLinks.get(sale.sale_key))!==sale.qty) continue;
    const key=sale.order_id+"|"+sale.vendor_item_id;
    const linked=linkedSales.get(key) ?? [];
    linked.push(sale);
    linkedSales.set(key,linked);
  }
  const channelMap = new Map<string,Set<OrderChannel>>();
  for (const o of orders) {
    const key = o.order_id+"|"+o.vendor_item_id;
    const set = channelMap.get(key) ?? new Set<OrderChannel>();
    set.add(channelOf(o.source));
    channelMap.set(key,set);
  }
  const settlements = sales.filter(s=>s.day.startsWith(month)).map(s=>{
    const set = channelMap.get(s.order_id+"|"+s.vendor_item_id);
    const channel = set?.size===1 ? [...set][0] : null;
    const refund = s.sale_type==="REFUND" || s.qty<0;
    const reason = [
      !channel && "배송 방식 미확인",
      refund && "환불 식별번호 없음 · 원본 대조",
      s.sale_key?.includes("#review:") && "동일 묶음 추가 줄 · 중복 또는 정정 확인",
      s.sale_date && !s.sale_date.startsWith(month) && "다른 달 결제",
      s.vendor_item_id!=="DELIVERY" && s.cost===null && "원판매 또는 원가 미확인",
      s.sale_amount!==undefined && s.service_fee!==undefined &&
        s.sale_amount-s.service_fee!==s.settlement_amount && "매출−수수료와 정산액 차이",
    ].filter(Boolean).join(" · ");
    return {...s,channel,reason};
  });
  const daily = days.map(day=>{
    // 주문 미리보기를 넣지 않는다. Wing 파일이 없을 때 자기 자신과 대조되는 것을 막는다.
    const wing = dailySales(day);
    const scoped = wing.revenue!==null && !wing.needsNewFullReport &&
      (day.wingSales===null || (day.wingSource==="wing_products" &&
        (day.wingItems?.length || day.wingSales===0) && day.wingItems?.every(i=>i.channel)));
    const parts = channels.map(channel=>{
      const have = Boolean(scoped && !wing.waiting.includes(channel));
      const rows = orders.filter(o=>o.day===day.date && channelOf(o.source)===channel);
      const items = wing.items.filter(i=>i.channel===channel);
      const ids = new Set([...rows.map(o=>o.vendor_item_id),...items.map(i=>i.vendorItemId)]);
      const lines = [...ids].map(id=>{
        const matches = rows.filter(o=>o.vendor_item_id===id);
        const item = items.find(i=>i.vendorItemId===id);
        const net = sum(matches,o=>o.net);
        const qty = sum(matches,o=>o.qty-o.take);
        const amount = have ? item?.amount ?? 0 : null;
        const diff = amount===null ? null : amount-net;
        const reasons:string[] = [];
        if (!have) reasons.push("Wing 판매방식별 자료 없음");
        else if (!matches.length) reasons.push("주문 없음 · 판매일 확인");
        else if (!item && (net || qty)) reasons.push("Wing 옵션 없음");
        else if ((item?.quantity ?? 0)!==qty) reasons.push("수량 차이 · 취소·반품일 확인");
        else if (diff) reasons.push("금액 차이 · 할인·반품 기준 확인");
        if (matches.some(o=>o.estimate)) reasons.push("분할 배송 단가가 달라 평균 적용");
        const rule = sellingCostOn(id,day.date,rules,rates);
        const costs = sellingCostWon(amount ?? 0,item?.quantity ?? 0,rule);
        const manual = raw.product_costs.filter(c=>c.vendor_item_id===id && c.effective_from<=day.date)
          .sort((a,b)=>b.effective_from.localeCompare(a.effective_from))[0];
        const linked = matches.flatMap(o=>linkedSales.get(o.order_id+"|"+id) ?? []);
        let cost = manual && item && item.quantity>0 ? Number(manual.unit_cost)*item.quantity : null;
        if (linked.length) cost = item && !diff && sum(linked,s=>s.qty)===item.quantity
          ? complete(linked.map(s=>s.cost)) : null;
        if (item) {
          if (cost===null) reasons.push("원가 미확인");
          if (rule.missing.includes("fee")) reasons.push("수수료 미확인");
          if (rule.missing.includes("logistics")) reasons.push("물류비 미확인");
          if (item.quantity<0 || item.amount<0 || matches.some(o=>o.take)) reasons.push("반품 원가·물류비 확인");
        }
        const margin = item && amount!==null && cost!==null && costs.total!==null &&
          item.quantity>0 && item.amount>=0 && !matches.some(o=>o.take)
          ? amount-cost-costs.total : null;
        return {id,matches,amount,net,diff,qty,wingQty:item?.quantity,cost,costs,margin,reasons};
      });
      const revenue = have ? sum(items,i=>i.amount) : null;
      const net = sum(rows,o=>o.net);
      return {channel,lines,net,revenue,diff:revenue===null ? null : revenue-net,
        absolute:have ? sum(lines,l=>Math.abs(l.diff!)) : null,
        margin:!have ? null : lines.length ? complete(lines.map(l=>l.margin)) : 0};
    });
    return {date:day.date,parts,ads:wing.advertising,
      adSource:day.pcAdLabel ?? ({ads_growth:"광고센터",ads_archive:"보관",ads_detail:"상세 보고서"}[day.advertisingSource!] ?? "자료 없음"),
      adDifference:day.adDetailDifference,revenue:wing.revenue,
      margin:complete(parts.map(p=>p.margin)),afterAds:wing.waiting.length || wing.needsNewFullReport ? null : wing.afterAdvertising};
  });
  const totals = channels.map((channel,index)=>{
    const parts = daily.map(d=>d.parts[index]);
    const recognized = settlements.filter(s=>s.channel===channel);
    return {channel,net:sum(parts,p=>p.net),wing:complete(parts.map(p=>p.revenue)),
      diff:complete(parts.map(p=>p.diff)),absolute:complete(parts.map(p=>p.absolute)),
      settlement:recognized.length ? sum(recognized,s=>Number(s.settlement_amount)) : null,
      margin:complete(parts.map(p=>p.margin)),missing:parts.filter(p=>p.revenue===null).length};
  });
  const dailyAds = complete(daily.map(d=>d.ads));
  const confirmed = input.confirmedAd != null && days.every(d=>d.wingSales!=null);
  const ads = confirmed ? input.confirmedAd! : dailyAds;
  const revenue = complete(daily.map(d=>d.revenue));
  const margin = complete(daily.map(d=>d.margin));
  const manualAds = raw.expenses.some(e=>e.expense_date.startsWith(month) && e.category==="광고비");
  const review = settlements.filter(s=>s.reason).length;
  const unclassified = settlements.filter(s=>!s.channel);
  const settlementTotal = settlements.length ? sum(settlements,s=>Number(s.settlement_amount)) : null;
  const unclassifiedAmount = sum(unclassified,s=>Number(s.settlement_amount));
  return {daily,dailyAds,confirmed,totals,settlements,unmatched,ads,manualAds,margin,review,unclassifiedAmount,settlementTotal,afterAds:confirmed && revenue!==null ? revenue-ads! : complete(daily.map(d=>d.afterAds)),
    afterMargin:margin===null || ads===null ? null : margin-ads};
}
