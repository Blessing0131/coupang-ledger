// WING 판매 자료가 빠진 날을 찾고, 수집기가 남긴 주문 합계를 '잠정'으로 붙인다.
// 잠정 금액은 확정 매출·마진 합계에 절대 더하지 않는다.
import {existsSync,readFileSync,statSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {priceDays} from './ledger.mjs';
import {reportDate} from './lib/daily-reports.ts';

export const lookback=31;
const dayMs=86400000;
const shift=(date,n)=>new Date(Date.parse(date)+n*dayMs).toISOString().slice(0,10);
// PC 장부와 수집기는 같은 사용자 폴더 아래에 나란히 있다.
export const ordersPath=folder=>join(dirname(folder),'CoupangLedger','pc-orders.json');

const text=(value,max)=>typeof value==='string'&&value.length<=max;
function validItem(i){
  return text(i?.vendorItemId,30)&&/^\d+$/.test(i.vendorItemId)&&text(i.name,500)&&['seller','growth'].includes(i.channel)&&
    Number.isSafeInteger(i.quantity)&&Number.isFinite(i.amount);
}
function parse(path){
  if(statSync(path).size>5_000_000)throw Error('size');
  const data=JSON.parse(readFileSync(path,'utf8'));
  if(data?.version!==1||data.mode!=='live'||!Number.isFinite(Date.parse(data.savedAt))||!Array.isArray(data.days)||
    new Set(data.days.map(d=>d?.date)).size!==data.days.length||
    data.days.some(d=>!reportDate(d.date)||typeof d.seller!=='boolean'||typeof d.growth!=='boolean'||
      !Array.isArray(d.items)||!d.items.every(validItem)))throw Error('orders');
  return data;
}
// 화면을 그릴 때마다 읽으므로 파일이 바뀐 때만 다시 해석한다.
export function orderReader(folder){
  const path=ordersPath(folder);
  let key='',value={days:[],savedAt:null,error:false};
  return ()=>{
    try{
      if(!existsSync(path)){key='';return value={days:[],savedAt:null,error:false};}
      const {mtimeMs,size}=statSync(path),next=mtimeMs+':'+size;
      if(next!==key){
        const {days,savedAt}=parse(path);
        value={days,savedAt,error:false};key=next;
      }
    }catch{key='';value={days:[],savedAt:null,error:true};}
    return value;
  };
}

const within=(date,today)=>date<=today&&date>=shift(today,-lookback);
export function attachOrders(ledger,orders,rates,today){
  const recent=orders.filter(d=>within(d.date,today)).map(d=>({date:d.date,items:d.items,
    amount:d.items.reduce((s,i)=>s+i.amount,0),quantity:d.items.reduce((s,i)=>s+i.quantity,0),
    api:true,partial:!d.seller||!d.growth,growthOrders:d.items.some(i=>i.channel==='growth')}));
  if(!recent.length)return ledger;
  const priced=new Map(priceDays(recent,{rates,center:{},report:{}}).map(({center,report,...d})=>[d.date,d]));
  const rows=ledger.map(d=>{
    const order=priced.get(d.date);
    priced.delete(d.date);
    // 예전 보관 자료의 주문이 있으면 그대로 둔다.
    return order&&!d.order?{...d,order}:d;
  });
  for(const [date,order] of priced)
    rows.push({date,items:[],quantity:null,amount:null,margin:null,parcel:null,center:null,report:null,order});
  return rows.sort((a,b)=>a.date.localeCompare(b.date));
}

// 자동으로 받거나 사람이 등록해야 할 판매일. 장부를 쓰기 시작한 날보다 앞은 묻지 않는다.
export function salesGaps(ledger,review,now){
  const kst=new Date(now+32400000),today=kst.toISOString().slice(0,10);
  const byDate=new Map(ledger.map(d=>[d.date,d]));
  const first=ledger.find(d=>Number.isFinite(d.amount))?.date;
  if(!first)return [];
  const early=new Set(review.filter(r=>r.early&&r.kind==='wing').map(r=>r.date));
  const last=shift(today,kst.getUTCHours()<8?-2:-1);   // 어제 자료는 오전 8시부터 받는다
  const result=[];
  for(let date=shift(today,-lookback);date<=last;date=shift(date,1)){
    const day=byDate.get(date),missing=!Number.isFinite(day?.amount);
    if(date<first||!missing&&!early.has(date))continue;
    const order=day?.order?.api?day.order:null;
    result.push({date,reason:missing?'missing':'early',
      order:order&&{amount:order.amount,quantity:order.quantity,partial:order.partial,growth:order.growthOrders}});
  }
  return result;
}

// 휴대폰에는 판매 자료가 없는 날의 주문 합계만 보낸다. 상품 내역은 보내지 않는다.
export function tentativeDays(orders,rows,today){
  const known=new Set(rows.map(d=>d.date));
  return orders.filter(d=>within(d.date,today)&&!known.has(d.date)).map(d=>({date:d.date,
    amount:Math.round(d.items.reduce((s,i)=>s+i.amount,0)),quantity:d.items.reduce((s,i)=>s+i.quantity,0),
    partial:d.date===today||!d.seller||!d.growth})).sort((a,b)=>a.date.localeCompare(b.date));
}
