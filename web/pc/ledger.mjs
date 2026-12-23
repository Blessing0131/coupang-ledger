import { isDeepStrictEqual } from 'node:util';
import { dailyOptionMargin } from './lib/daily-option-margins.ts';
import { reportDate } from './lib/daily-reports.ts';
import { EXPENSE_CATEGORIES } from './lib/expenses.ts';
import { parseAds } from './ads.mjs';
import { InputError } from './wing.mjs';

const won=value=>Number.isSafeInteger(value) && Math.abs(value)<=1_000_000_000;
const clean=(value,limit)=>typeof value==='string'?value.trim().slice(0,limit):'';
function rate(row) {
  const id=clean(row?.id,32);
  const from=row?.from;
  const unitMargin=row?.unitMargin;
  const parcel=row?.parcel??0;
  if (!/^\d{1,30}$/.test(id)||!reportDate(from)||!won(unitMargin)||!won(parcel)||parcel<0)
    throw new InputError('옵션 ID, 적용일, 개당 마진과 이미 차감한 택배비를 확인해 주세요.');
  return {id,from,unitMargin,parcel,name:clean(row.name,500),grade:clean(row.grade,60)};
}

export function adjust(settings,input) {
  if (input?.kind==='manual') {
    const {date,basis,amount,parcel,ad}=input;
    if (!reportDate(date)||date.startsWith('0000')||!['wing','order'].includes(basis)||
        (amount!==null&&!won(amount)) || !won(parcel) || (amount===null&&parcel!==0) ||
        (ad!==null&&(!won(ad)||ad<0)))
      throw new InputError('날짜와 원 단위 금액을 확인해 주세요. 광고비는 0원 이상이어야 합니다.');
    // Keep the two sales bases independent. Spend belongs to the date.
    const manual={...settings.manual};
    const entry={...manual[date]};
    if(amount===null) delete entry[basis];
    else entry[basis]={amount,parcel};
    if(ad===null) delete entry.ad;
    else entry.ad=ad;
    if(Object.keys(entry).length) manual[date]=entry;
    else delete manual[date];
    return {...settings,manual};
  }
  if (input?.kind==='expense') {
    const {category,month,amount}=input;
    if (!/^\d{4}-\d{2}$/.test(month)||!reportDate(month+'-01')||!EXPENSE_CATEGORIES.includes(category)||
        category==='광고비'||(amount===null ? input.reset!==true : !won(amount)||amount<0)) throw new InputError('비용의 월, 항목, 금액을 확인해 주세요.');
    const expenses=settings.expenses.filter(v=>v.month!==month||v.category!==category);
    if(amount!==null) expenses.push({category,month,amount});
    return {...settings,expenses:expenses.sort((a,b)=>a.month.localeCompare(b.month)||a.category.localeCompare(b.category))};
  }
  if (input?.kind==='rate') {
    const item=rate(input);
    return {...settings,rates:mergeRates(settings.rates,[item])};
  }
  throw new InputError('저장할 항목을 확인해 주세요.');
}

// Only replace values in the display layer. Import and repricing always use
// the unedited data, so clearing a manual field reveals the latest source.
export function applyManual(ledger,manual={}) {
  if(!Object.keys(manual).length) return ledger;
  const byDate=new Map(ledger.map(day=>[day.date,day]));
  const override=(day,entry)=>entry ? {...day,automaticMargin:day.margin,automaticParcel:day.parcel,
    margin:entry.amount,parcel:entry.parcel,manualMargin:true,workbookMargin:false} : day;
  for(const [date,entry] of Object.entries(manual)) {
    const original=byDate.get(date);
    if(!original && !entry.wing && entry.ad==null) continue;
    const day=original??{date,amount:null,quantity:null,items:[],margin:null,parcel:null,center:null,report:null};
    const row={...override(day,entry.wing)};
    if(day.order) row.order=override(day.order,entry.order);
    if(entry.ad!=null) row.manualAd=entry.ad;
    byDate.set(date,row);
  }
  return [...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date));
}

function mergeRates(original,added) {
  const key=v=>v.id+'|'+v.from;
  const index=new Map(original.map(v=>[key(v),v]));
  const seen=new Set();
  for (const row of added) {
    if (seen.has(key(row))) throw new InputError('같은 적용일에 중복된 옵션이 있습니다.');
    index.set(key(row),row);
    seen.add(key(row));
  }
  return [...index.values()].sort((a,b)=>a.from.localeCompare(b.from)||a.id.localeCompare(b.id));
}

// auto: 사람이 보지 않고 저장하는 경우. 아직 끝나지 않은 오늘 금액은 넣지 않고,
// 이미 다른 금액이 있는 날짜만 held로 돌려준 뒤 나머지는 저장한다.
export async function previewFile(buffer,source,settings,today,fileVendor,auto=false) {
  let summary,config,firstDate,latestDate;
  const held=[];
  let fileRows;
  const warnings=[];
  if (source==='rates') {
    let rows;
    try {rows=JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/,''));}
    catch { throw new InputError('옵션별 마진 JSON 파일을 확인해 주세요.'); }
    if(!Array.isArray(rows)||!rows.length||rows.length>5000) throw new InputError('옵션별 마진 목록을 확인해 주세요.');
    const inputs=rows.map(rate);
    const rates=mergeRates(settings.rates,inputs);
    const replaced=inputs.filter(r=>settings.rates.some(o=>o.id===r.id && o.from===r.from && !isDeepStrictEqual(o,r)));
    const dates=inputs.map(i=>i.from).sort();
    summary='옵션별 지정 마진 '+inputs.length+'건 · 적용일 '+dates[0]+(dates.at(-1)!==dates[0]?' ~ '+dates.at(-1):'');
    if(replaced.length) warnings.push('같은 옵션과 적용일의 기존 마진 '+replaced.length+'건이 바뀝니다.');
    config={...settings,rates};
  } else {
    if(!['center','report'].includes(source)) throw new InputError('광고비 종류를 선택해 주세요.');
    if(fileVendor && settings.downloads && fileVendor!==settings.downloads.vendor)
      throw new InputError('자동 반영을 설정한 업체와 다른 업체의 파일입니다. 업체 코드를 확인해 주세요.');
    const all=await parseAds(buffer,source,today,fileVendor??settings.downloads?.vendor,warnings);
    if(!all.length) throw new InputError('광고비 자료가 비어 있습니다.');
    const days=auto?all.filter(d=>d.date<today):all;
    fileRows=days;
    if(!auto && all.some(d=>d.date===today)) warnings.push('오늘 광고비는 아직 늘어날 수 있습니다. 내일 다시 가져와 확인해 주세요.');
    if(!days.length) return {config:settings,summary:'오늘 광고비만 있어 내일 다시 확인합니다.',warnings,held,
      firstDate:null,latestDate:null,unchanged:true};
    firstDate=days[0].date;
    latestDate=days.at(-1).date;
    const next={...settings[source]};
    let changed=0, sum=0;
    for(const row of days){
      if(next[row.date]!==undefined && next[row.date]!==row.amount){
        if(auto){held.push({date:row.date,stored:next[row.date],seen:row.amount});continue;}
        changed++;
      }
      sum+=row.amount;
      next[row.date]=row.amount;
    }
    const label=source==='center'?'광고센터':'상품광고 보고서';
    summary=label+' '+days[0].date+' ~ '+days.at(-1).date+' · '+days.length+'일 · '+sum.toLocaleString('ko-KR')+'원';
    if(changed) warnings.push('같은 출처의 기존 광고비 '+changed+'일이 바뀝니다.');
    config={...settings,[source]:next};
  }
  return {config,summary,warnings,held,rows:fileRows,firstDate,latestDate,unchanged:isDeepStrictEqual(config,settings)};
}

export function receiptStatus(days,settings,now) {
  const kst=new Date(now+9*3600_000);
  const date=new Date(kst.getTime()-86400_000).toISOString().slice(0,10);
  const latest=values=>Object.keys(values).sort().at(-1)??null;
  return {date,afterEight:kst.getUTCHours()>=8,
    center:settings.center[date]??null,report:settings.report[date]??null,
    latestCenter:latest(settings.center),latestReport:latest(settings.report),
    missing:days.map(d=>d.date).filter(d=>d<=date && settings.center[d]==null && settings.report[d]==null).sort()};
}

// Preserve ad-only dates and unknowns. The existing calculator prices only
// confirmed WING rows. Never return a partial subtotal as a whole-day margin.
export function priceDays(days,settings) {
  const sales=new Map(days.map(d=>[d.date,d]));
  const dates=new Set([...sales.keys(),...Object.keys(settings.center),...Object.keys(settings.report)]);
  const rates=[...settings.rates].sort((a,b)=>a.from.localeCompare(b.from));
  const options=new Map();
  let cursor=0;
  return [...dates].sort().map(date=>{
    while(cursor<rates.length && rates[cursor].from<=date){
      const r=rates[cursor++];
      options.set(r.id,{...r,channel:'domestic',fixedUnitMargin:r.unitMargin,includedParcelCost:r.parcel,purchases:[],price:null});
    }
    const day=sales.get(date);
    const ads={center:settings.center[date]??null,report:settings.report[date]??null};
    if(!day) return {date,...ads,quantity:null,amount:null,margin:null,parcel:null,items:[]};
    const result=dailyOptionMargin({date,wingSource:'wing_products',wingItems:day.items,wingSales:day.amount,
      wingQuantity:day.quantity,advertisingSpend:null},options);
    const items=result.items.map(({marginCents,parcelCents, ...row})=>{
      const rule=options.get(row.vendorItemId);
      return {...row,grade:row.grade||rule?.grade||'',name:rule?.name||row.name,
        margin:marginCents===null?null:marginCents/100};
    });
    // Only seller-shipped lines may already contain an estimated parcel cost.
    const parcel=result.items.reduce((s,i)=>s+(i.channel==='seller'?i.parcelCents:0),0)/100;
    return {...day,...ads,items,margin:result.salesComplete?result.salesCents/100:null,parcel};
  });
}
