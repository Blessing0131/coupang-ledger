import {smartView} from './smartstore.mjs';
import {readFileSync, mkdirSync, writeFileSync, existsSync, renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {reportDate} from './lib/daily-reports.ts';
import {EXPENSE_CATEGORIES} from './lib/expenses.ts';
import {openStore} from './store.mjs';
import {readHistory, historyView} from './history.mjs';
import {sellerUnitMargin} from './lib/option-margins.ts';
import {applyManual} from './ledger.mjs';
import {markConflicts,unresolved} from './conflicts.mjs';
import {readConfirmed} from './ledger-files.mjs';
import {orderReader,tentativeDays} from './gaps.mjs';

// Keep the existing lower bound for private WING sales. Rates can start earlier.
// Never include credentials, order records, raw reports, paths or free-form notes.
export const firstMonth = '2026-01';
const adKeys = ['manualAd','center','report','archiveAd'];
const finite = Number.isFinite;
const validId = id => typeof id === 'string' && /^\d{1,30}$/.test(id);
// 문구에는 날짜와 항목 이름만 넣는다. PC 화면에 그대로 보여 준다.
export class PrepareError extends Error {}
function check(ok, message) {
  if (!ok) throw new PrepareError(message);
}
function label(value) {
  if (value == null) return undefined;
  check(typeof value === 'string' && value.length <= 500 &&
    !/[@\\]|https?:|[\r\n]|01[016789][- ]?\d{3,4}[- ]?\d{4}|(?:password|token|secret|apikey)\s*[:=]/i.test(value),
    '상품명 또는 등급에 외부로 보내면 안 되는 정보가 있는지 확인하세요.');
  return value;
}
function sourceLabel(source) {
  const prefix = String(source ?? '').split('SELLER_')[0].replace(/ · $/, '');
  return /^WING (?:상품별 보관 자료|일별 합계(?: · (?:주문|정산) 대조)?|판매분석 · (?:판매된 옵션 \d+개 화면 확인|상품별 판매 엑셀 및 화면 대조)|보관 자료|옵션별 엑셀|화면 기록|상품별 판매 엑셀)$/.test(prefix)
    ? prefix : 'WING';
}
function projectItem(i) {
  check(validId(i.vendorItemId) && ['seller','growth'].includes(i.channel) &&
    finite(i.amount) && Number.isSafeInteger(i.quantity) &&
    [i.unitMargin,i.margin,i.cancelQuantity,i.cancelAmount].every(v => v == null || finite(v)),
    '판매 옵션의 ID, 배송 방식, 수량과 금액을 확인하세요.');
  return {name:label(i.name),id:i.vendorItemId,channel:i.channel,grade:label(i.grade),
    amount:i.amount,quantity:i.quantity,unitMargin:i.unitMargin,margin:i.margin,
    cancelQuantity:i.cancelQuantity,cancelAmount:i.cancelAmount};
}
function at(place,operation) {
  try { return operation(); }
  catch(e) { throw e instanceof PrepareError ? new PrepareError(place+' '+e.message) : e; }
}
export function project(view) {
  const seen = new Set(), rows = [], pending = [];
  for (const d of view.ledger) {
    check(reportDate(d.date),'판매 날짜를 확인하세요.');
    if (d.date < firstMonth) continue;
    const adSource = adKeys.find(k => finite(d[k]));
    if (d.amount == null) {
      check(!seen.has(d.date) && !d.items?.length && d.quantity==null &&
        (d.margin==null || (d.manualMargin===true && finite(d.margin))) &&
        adKeys.every(k=>d[k]==null || (finite(d[k]) && d[k]>=0)), d.date+' 광고비 또는 직접 입력한 마진을 확인하세요.');
      seen.add(d.date);
      if(adSource || d.margin!=null) pending.push({date:d.date,adSource,ad:adSource?d[adSource]:null,margin:d.margin??null,...(d.conflict&&{conflict:true}),...(d.early&&{early:true})});
      continue;
    }
    check(reportDate(d.date) && !seen.has(d.date) && finite(d.amount) &&
      Number.isSafeInteger(d.quantity) && (d.margin == null || finite(d.margin)) &&
      [d.parcel,d.automaticMargin].every(v=>v==null || finite(v)) &&
      [d.manualMargin,d.workbookMargin].every(v=>v==null || typeof v==='boolean') &&
      adKeys.every(k=>d[k]==null || (finite(d[k]) && d[k]>=0)), d.date+' 날짜가 겹치거나 일별 금액에 오류가 있습니다.');
    seen.add(d.date);
    const items = d.items.map(item=>at(d.date,()=>projectItem(item))).filter(i=>i.quantity||i.amount||i.cancelAmount||i.cancelQuantity);
    if (d.items.length) {
      for (const key of ['amount','quantity']) {
        check(items.reduce((s,i)=>s+i[key],0) === d[key], d.date+' 옵션 합계가 일별 판매 자료와 다릅니다.');
      }
      if (!d.manualMargin && !d.workbookMargin && d.margin != null) {
        check(items.every(i=>finite(i.margin)) &&
          Math.round(d.margin*100) === items.reduce((s,i)=>s+Math.round(i.margin*100),0),
          d.date+' 옵션 마진과 일별 마진이 다릅니다.');
      }
    }
    rows.push({date:d.date,amount:d.amount,quantity:d.quantity,margin:d.margin,
      manual:d.manualMargin,auto:d.automaticMargin,book:d.workbookMargin,parcel:d.parcel,
      source:sourceLabel(d.source),adSource,...(d.conflict&&{conflict:true}),...(d.early&&{early:true}),...(finite(d.center)&&finite(d.report)?{adDifference:d.center-d.report}:{}),ad:adSource?d[adSource]:null,items});
  }
  check(rows.length,'조회할 판매 자료가 없습니다.');
  const rates = view.rates.map(r=>{
    check(validId(r.id) && reportDate(r.from) && finite(r.unitMargin),'옵션별 마진을 확인하세요.');
    const [name,grade]=at('옵션 '+r.id,()=>[label(r.name),label(r.grade)]);
    return {id:r.id,from:r.from,name,grade,unitMargin:r.unitMargin,sellerUnitMargin:sellerUnitMargin(r.unitMargin,r.parcel)};
  });
  const expenses = view.expenses.filter(e=>e.month>=firstMonth).map(({category,month,amount})=>{
    check(reportDate(month+'-01') && EXPENSE_CATEGORIES.includes(category) && category!=='광고비'
      && finite(amount) && amount>=0,'월 비용을 확인하세요.');
    return {category,month,amount};
  });
  return {rows:rows.sort((a,b)=>a.date.localeCompare(b.date)),rates,expenses,...(pending.length?{pending}:{})};
}

// Publish only coarse status codes, KST dates and successful check times.
export function publicChecks(raw){
  if(!reportDate(raw?.day))return;
  const timestamp=n=>Number.isSafeInteger(n)&&n>0&&n<8640000000000000?n:undefined;
  const result={day:raw.day,api:[0,10,11,12,13,14,15,16,17,18].includes(raw.api)?raw.api:undefined,
    apiSuccess:timestamp(raw.apiSuccess)};
  for(const key of ['wing','ads']){
    const part=raw[key];
    result[key]={status:['off','ok','early','conflict','failed'].includes(part?.status)?part.status:'unknown',
      lastSuccess:timestamp(part?.lastSuccess)};
  }
  return result;
}

export function prepare(folder,now=Date.now()) {
  const history=readHistory(join(folder,'history.json'));
  check(history,'PC 장부 보관 자료가 없습니다.');
  const db=openStore(join(folder,'daily.sqlite3'),{demo:true});
  try {
    const settings=db.settings(), view=historyView(history,db.list(),settings);
    view.ledger=markConflicts(applyManual(view.ledger,settings.manual),unresolved(folder,db,history,settings.manual));
    const data=project(view);
    const today=new Date(now+32400000).toISOString().slice(0,10);
    const tentative=tentativeDays(orderReader(folder)().days,data.rows,today).filter(d=>d.date>=firstMonth);
    if(tentative.length)data.tentative=tentative;
    const smart=smartView(folder,true).days;
    if(smart.length){
      const failed=join(folder,'naver-status.json');
      let dates=new Set();
      if(existsSync(failed)){
        const report=JSON.parse(readFileSync(failed,'utf8'));
        dates=new Set(report.outstanding??[]);
      }
      data.smart=smart.map(d=>dates.has(d.date)?{...d,stale:true}:d);
    }
    const status=join(folder,'collection-status.json');
    if(existsSync(status)){
      try{data.checks=publicChecks(JSON.parse(readFileSync(status,'utf8')));}catch{ /* optional status */ }
    }
    // Monthly confirmations live separately in the deployed calculator.
    let ads;
    try { ads=readConfirmed(join(folder,'confirmed-ads.json')); }
    catch { check(false,'월 광고비 확정 파일(confirmed-ads.json)을 읽지 못했습니다.'); }
    const confirmations=Object.entries(ads).filter(([k])=>k>=firstMonth);
    return {data,confirmations};
  } finally { db.close(); }
}

export function stage(folder,data) {
  const parent=join(folder,'온라인준비');
  mkdirSync(parent,{recursive:true});
  const target=join(parent,'ledger.json');
  const body=JSON.stringify(data);
  if(existsSync(target) && readFileSync(target,'utf8')===body) return {target,changed:false};
  const pending=join(parent,randomUUID()+'.tmp');
  writeFileSync(pending,body,{flag:'wx',mode:0o600});
  renameSync(pending,target);
  return {target,changed:true};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {
    const folder=join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'CoupangLedgerPC');
    const {data,confirmations}=prepare(folder), {rows,rates,expenses}=data;
    const ads=rows.filter(r=>r.ad!=null);
    const {target,changed}=stage(folder,data);
    console.log('PC 장부 검산 완료 · 웹 전송 전');
    console.log('판매',rows.length,'일 / 최근',rows.at(-1).date,'· 광고비',ads.length,'일 / 최근',ads.at(-1)?.date??'없음');
    console.log('옵션 마진',rates.length,'건 · 월 비용',expenses.length,'건 · 마진 미입력',rows.filter(d=>d.margin==null).length,'일');
    for(const [month,value] of confirmations) console.log('웹에 별도 확인할 월 광고비',month,value,'원');
    console.log(changed?'준비 파일 저장':'이전 준비 파일과 동일',target);
    console.log('개인 자료입니다. 공개 저장소에 올리지 마세요.');
  }catch(e){console.error('준비 중단',e.message);process.exitCode=1;}
}
