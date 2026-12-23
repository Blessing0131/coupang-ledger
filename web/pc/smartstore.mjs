// One complete payment day for a single shop. A correction replaces its original day.
// This is an explicit interchange format, not an assumption about Naver's native export.
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {reportDate} from './lib/daily-reports.ts';
import {InputError} from './wing.mjs';
import {openStore,StoreError,sameDay} from './store.mjs';

const filename=folder=>join(folder,'smartstore.sqlite3');
const fields=['결제일','상품주문번호','상품번호','순수량','순매출'];
const check=(condition,message)=>{if(!condition)throw new InputError(message);};

export function smartDay(text,today,share){
  check(typeof text==='string' && typeof share==='boolean','표와 공유 여부를 확인하세요.');
  const [header,...rows]=text.replace(/^\uFEFF/,'').replace(/[\r\n]+$/,'').split(/\r?\n/);
  const separator=header.includes('\t')?'\t':',';
  check(header===fields.join(separator)&&rows.length&&rows.length<=20000,
    '다섯 열의 제목과 하루 전체 내역을 확인하세요. 최대 2만 줄입니다.');
  const seen=new Set(),items=[];
  let date,quantity=0,amount=0;
  for(const [i,row] of rows.entries()){
    const cells=row.split(separator).map(v=>v.trim());
    const [day,line,product,units,won]=cells;
    date??=day;
    check(cells.length===5 && day===date && reportDate(day) && day<=today &&
      /^\d{1,30}$/.test(line) && /^\d{1,30}$/.test(product) &&
      /^\d{1,7}$/.test(units) && /^\d{1,13}$/.test(won) && (+units!==0||+won===0),
      (i+2)+'행의 결제일, 번호, 순수량과 순매출을 확인하세요.');
    check(!seen.has(line),(i+2)+'행의 상품주문번호가 중복됩니다.');
    seen.add(line);
    items.push({line,product,quantity:+units,amount:+won});
    quantity+=+units;
    amount+=+won;
    check(Number.isSafeInteger(amount),'금액 자릿수를 확인하세요.');
  }
  return {source:'smartstore',date,quantity,amount,items,share};
}

export function smartSummary(folder,sharedOnly=false){
  if(!existsSync(filename(folder)))return [];
  const store=openStore(filename(folder),{demo:true});
  try{
    const settings=store.settings();
    return store.list().filter(d=>!sharedOnly||scopeOf(d,settings)!=='none').map(d=>{
      check(d.source==='smartstore'&&reportDate(d.date)&&Number.isSafeInteger(d.quantity)&&Number.isSafeInteger(d.amount),
        '스마트스토어 장부를 확인하세요.');
      return {date:d.date,quantity:d.quantity,amount:d.amount,...(!sharedOnly&&{scope:scopeOf(d,settings)})};
    });
  }finally{store.close();}
}

export function smartAction(folder,action,day,expected){
  const target=filename(folder);
  if(action==='backup')check(existsSync(target),'먼저 스마트스토어 판매를 등록하세요.');
  const store=openStore(target);
  try{
    if(action==='backup')return {path:store.backup()};
    const prior=store.get(day.date);
    check(!prior||prior.origin===day.origin,'수기 자료와 API 자료가 겹칩니다. 기존 자료를 보존했습니다.');
    check(!prior?.channel||!day.channel||day.channel===prior.channel,'스토어가 달라 저장하지 않았습니다.');
    const items=new Map(day.items.map(item=>[item.line,item.product]));
    for(const existing of store.list()){
      check(!existing.channel||!day.channel||day.channel===existing.channel,'다른 스토어와 합칠 수 없습니다.');
      check(existing.source==='smartstore','스마트스토어 전용 장부를 확인하세요.');
      if(existing.date===day.date)continue;
      check(!existing.items.some(item=>items.has(item.line)),'다른 결제일에 같은 상품주문번호가 있습니다.');
    }
    if(action==='save'&&!sameDay(prior,day)&&((prior||expected)&&!sameDay(prior,expected)))
      throw new StoreError('미리보기 이후 자료가 변경됐습니다. 다시 확인하세요.');
    check(!prior||prior.items.every(item=>items.get(item.line)===item.product),
      '기존 상품주문이 빠지거나 상품번호가 다릅니다. 전액 취소는 수량과 금액을 0으로 남기세요.');
    if(action==='save'){
      const config=store.settings(),next=choose(day,config);
      const shared=next!==config&&store.configure(config.revision,next);
      return store.save(day,expected)||shared;
    }
    return prior;
  }finally{store.close();}
}

// Use the existing settings history of the separate store. A price is effective
// on the original payment day, including after a later quantity correction.
const sku=i=>i.product+(i.option?'/'+i.option:'');
const money=v=>Number.isSafeInteger(v)&&v>=0&&v<1e13;
const total=values=>{
  if(values.some(v=>v==null))return null;
  const value=values.reduce((a,b)=>a+b,0);
  check(Number.isSafeInteger(value),'네이버 비용 합계를 확인하세요.');
  return value;
};
// 휴대폰 장부로 실제로 나가는 범위. 표시와 전송이 같은 규칙을 쓴다.
export function scopeOf(day,settings){
  const m=settings.manual?.[day.date]??{};
  if(m.share??day.profitShare??false)return 'profit';
  return day.share===true&&m.share!==false?'sales':'none';
}
// 표를 다시 등록하면서 고른 공유 여부가 전에 비용 화면에서 고른 것보다 우선한다.
function choose(day,settings){
  const m=settings.manual?.[day.date];
  if(day.origin==='naver'||m?.share===undefined||m.share===day.share)return settings;
  const {share:unused,...rest}=m;
  return {...settings,manual:{...settings.manual,[day.date]:day.share?rest:{...rest,share:false}}};
}
// 저장하기 전에 그대로 저장했을 때의 공유 범위를 알려준다.
export function smartScope(folder,day){
  if(!existsSync(filename(folder)))return {scope:scopeOf(day,{}),changed:false};
  const store=openStore(filename(folder),{demo:true});
  try{
    const config=store.settings(),next=choose(day,config);
    return {scope:scopeOf(day,next),changed:next!==config};
  }finally{store.close();}
}
function daily(day,settings,shared){
  const m=settings.manual?.[day.date]??{};
  const result={date:day.date,quantity:day.quantity,amount:day.amount};
  const scope=scopeOf(day,settings);
  if(shared&&scope!=='profit')return scope==='sales'?result:null;
  const prices=new Map();
  for(const r of settings.rates)if(r.from<=day.date&&(!prices.has(r.id)||prices.get(r.id).from<r.from))prices.set(r.id,r);
  const products=new Map();
  for(const i of day.items){
    const id=sku(i),rate=prices.get(id);
    const p=products.get(id)??{id,quantity:0,amount:0,price:rate?.price??null,from:rate?.from??null};
    p.quantity+=i.quantity;
    p.amount+=i.amount;
    products.set(id,p);
  }
  const list=[...products.values()];
  const goods=day.items.some(i=>i.unknownOption&&i.quantity)?null:total(list.map(p=>!p.quantity?0:p.price==null?null:p.price*p.quantity));
  const fee=total(day.items.map(i=>Object.hasOwn(i,'fee')?i.fee:i.quantity?null:0));
  const changed=m.basis&&(m.basis.amount!==day.amount||m.basis.quantity!==day.quantity);
  const costs={goods:m.goods??goods,fee:m.fee??fee,shipping:m.shipping??null,ad:m.ad??null,extra:m.extra??0,
    review:!!changed||day.items.some(i=>i.review===true),estimatedFee:m.fee==null&&fee!=null&&day.quantity>0};
  if(day.items.some(i=>i.open===true))costs.open=true;
  if(shared)return {...result,...costs};
  return {...result,...costs,share:scope==='profit',scope,api:day.origin==='naver',list,manual:m,autoFee:fee,autoGoods:goods};
}

export function smartDays(folder){
  if(!existsSync(filename(folder)))return [];
  const store=openStore(filename(folder),{demo:true});
  try{return store.list();}finally{store.close();}
}

export function smartView(folder,shared=false){
  if(!existsSync(filename(folder)))return {days:[],revision:0};
  const store=openStore(filename(folder),{demo:true});
  try{
    const config=store.settings();
    const days=store.list().map(d=>{
      check(d.source==='smartstore'&&reportDate(d.date)&&money(d.quantity)&&Number.isSafeInteger(d.amount),'네이버 장부를 확인하세요.');
      return daily(d,config,shared);
    }).filter(Boolean);
    return shared?{days}:{days,revision:config.revision};
  }finally{store.close();}
}

export function smartCosts(folder,{date,revision,units,share,...values}){
  check(reportDate(date)&&typeof share==='boolean'&&units&&typeof units==='object'&&!Array.isArray(units),'날짜와 비용을 확인하세요.');
  const store=openStore(filename(folder));
  try{
    const day=store.get(date),config=store.settings();
    check(day?.source==='smartstore','이 날짜의 판매 자료를 먼저 등록하세요.');
    const ids=new Set(day.items.map(sku));
    const rates=config.rates.filter(r=>r.from!==date||!Object.hasOwn(units,r.id));
    for(const [id,price] of Object.entries(units)){
      check(ids.has(id)&&(price===null||money(price)),'상품과 개당 원가를 확인하세요.');
      if(price!=null)rates.push({id,from:date,price});
    }
    const entry={share,basis:{quantity:day.quantity,amount:day.amount}};
    for(const key of ['goods','fee','shipping','ad','extra']){
      const v=values[key];
      if(v==null)continue;
      check(money(v),'금액은 0 이상의 정수로 입력하세요.');
      entry[key]=v;
    }
    const next={...config,rates,manual:{...config.manual,[date]:entry}};
    for(const d of store.list())if(d.date>=date)daily(d,next,false);
    return store.configure(revision,next);
  }finally{store.close();}
}
