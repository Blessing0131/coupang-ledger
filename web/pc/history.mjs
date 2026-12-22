import {readFileSync} from 'node:fs';
import {dailyOptionMargin} from './lib/daily-option-margins.ts';
import {reportDate} from './lib/daily-reports.ts';
import {adjust, priceDays} from './ledger.mjs';

// Historical data is a read-only layer. Never write it to the WING import
// table or turn an old Excel advertising figure into a new center receipt.
export function readHistory(path) {
  let data;
  try { data=JSON.parse(readFileSync(path,'utf8')); }
  catch(e) {
    if(e.code==='ENOENT') return null;
    throw e;
  }
  if(data.version!==1 || !Array.isArray(data.sales) || !Array.isArray(data.orders)
      || !data.workbook || typeof data.workbook!=='object')
    throw new Error('장부 보관 파일 형식을 확인해 주세요.');
  for(const amounts of [data.center,data.archiveAds]) {
    if(!amounts || typeof amounts!=='object' || Object.entries(amounts).some(([date,v])=>!reportDate(date)||!Number.isFinite(v)))
      throw new Error('광고비 보관 자료를 확인해 주세요.');
  }
  for (const [month,summary] of Object.entries(data.workbook)) {
    if(!reportDate(month+'-01') || !['amount','margin','ad','cost','net'].every(k=>Number.isFinite(summary?.[k])))
      throw new Error('월별 보관 자료를 확인해 주세요.');
  }
  for(const rows of [data.sales,data.orders]) {
    const seen=new Set();
    for(const row of rows) {
      if(!reportDate(row.date)||seen.has(row.date)||!Number.isFinite(row.amount)||
        !Number.isSafeInteger(row.quantity)||!Array.isArray(row.items)) throw new Error('보관 자료 날짜와 금액을 확인해 주세요.');
      if(row.items.some(i=>!i || !/^\d+$/.test(i.vendorItemId) || !Number.isFinite(i.amount) || !Number.isSafeInteger(i.quantity)))
        throw new Error('옵션별 판매 자료를 확인해 주세요.');
      seen.add(row.date);
    }
  }
  let settings={rates:[],expenses:[]};
  for(const r of data.rates) settings=adjust(settings,{...r,kind:'rate'});
  for(const r of data.expenses) settings=adjust(settings,{...r,kind:'expense'});
  return {...data,...settings};
}

const merge=(saved,current,key)=>[...new Map([...saved,...current].map(row=>[key(row),row])).values()];

export function historyView(history,days,config) {
  const rates=merge(history.rates,config.rates,r=>r.id+'|'+r.from);
  const expenses=merge(history.expenses,config.expenses,r=>r.month+'|'+r.category);
  const archived=history.sales.map(d=>({...d,archived:true}));
  const sales=merge(archived,days,d=>d.date);
  const center={...history.center,...config.center};
  const orders=new Map(priceDays(history.orders,{rates,center:{},report:{}}).map(row=>[row.date,row]));
  const ledger=priceDays(sales,{...config,rates,center});
  const seen=new Set(ledger.map(d=>d.date));
  for(const date of [...Object.keys(history.archiveAds),...orders.keys()]) {
    if(seen.has(date)) continue;
    ledger.push({date,items:[],quantity:null,amount:null,margin:null,parcel:null,center:null,report:null});
    seen.add(date);
  }
  for(const day of ledger) {
    day.order=orders.get(day.date);
    day.archiveAd=history.archiveAds[day.date]??null;
    if(!day.archived || day.margin!==null || !day.workbookMarginArchive) continue;
    const check=dailyOptionMargin({date:day.date,wingSource:'wing_summary',wingSales:day.amount,
      wingQuantity:day.quantity,advertisingSpend:null,workbookMarginArchive:day.workbookMarginArchive},new Map());
    if(check.source==='workbook' && check.salesComplete) {
      day.margin=check.salesCents/100;
      day.workbookMargin=true;
      day.parcel=null;
    }
  }
  return {ledger:ledger.sort((a,b)=>a.date.localeCompare(b.date)),rates,expenses,workbook:history.workbook};
}
