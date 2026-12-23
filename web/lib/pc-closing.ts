import { salesMonthDays } from "./daily-sales.ts";
import type { OrderChannel } from "./daily-reports";

const adLabels = {manualAd:"직접 입력",center:"광고센터",report:"상세 보고서",archiveAd:"보관"};
type Row = {date:string;amount:number;quantity:number;ad:number|null;adSource?:keyof typeof adLabels;adDifference?:number;
  items:{id:string;name?:string;channel:OrderChannel;quantity:number;amount:number}[]};
type Snapshot = {updatedAt:string;data:{rows:Row[];pending?:Pick<Row,"date"|"ad"|"adSource">[]};confirmations:[string,number][]};

// A bound shop uses a single source for the whole month. Never fill gaps with another shop or upload.
export function pcClosingMonth(month:string, snapshot:Snapshot) {
  const days=salesMonthDays(month,[]);
  const seen=new Set<string>();
  if(!Number.isFinite(Date.parse(snapshot.updatedAt))) throw Error("저장 시각 확인 필요");
  for(const row of [...snapshot.data.rows,...(snapshot.data.pending??[])]) {
    if(!row.date.startsWith(month+"-")) continue;
    const day=days.find(d=>d.date===row.date);
    if(!day||seen.has(row.date)||!(row.ad===null || Number.isFinite(row.ad)&&row.ad>=0)) throw Error("일별 광고비 확인 필요");
    seen.add(row.date);
    day.advertisingSpend=row.ad;
    if(row.ad!=null)day.pcAdLabel=row.adSource?adLabels[row.adSource]:"PC 장부";
    if(!("items" in row)) continue;
    const sale=row as Row;
    if(!Number.isFinite(sale.amount)||!Number.isSafeInteger(sale.quantity))throw Error("판매 합계 확인 필요");
    day.wingSales=sale.amount;
    day.wingQuantity=sale.quantity;
    day.adDetailDifference=sale.adDifference;
    day.wingSource=sale.items.length?"wing_products":"wing_summary";
    const keys=new Set<string>();
    day.wingItems=sale.items.map(i=>{
      const key=i.channel+"|"+i.id;
      if(!["seller","growth"].includes(i.channel)||!/^\d+$/.test(i.id)||keys.has(key)||
        !Number.isFinite(i.amount)||!Number.isSafeInteger(i.quantity))throw Error("판매 옵션 확인 필요");
      keys.add(key);
      return {vendorItemId:i.id,name:i.name??"",quantity:i.quantity,amount:i.amount,channel:i.channel};
    });
    if(sale.items.length && (sale.items.reduce((n,i)=>n+i.amount,0)!==sale.amount ||
      sale.items.reduce((n,i)=>n+i.quantity,0)!==sale.quantity))throw Error("판매 합계 불일치");
  }
  const matches=snapshot.confirmations.filter(([m])=>m===month);
  const confirmedAd=matches[0]?.[1];
  if(matches.length>1 || matches.length && !(Number.isFinite(confirmedAd)&&confirmedAd>=0))throw Error("월 광고비 확인 필요");
  return {days,confirmedAd,pcUpdated:snapshot.updatedAt};
}
