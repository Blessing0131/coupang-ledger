// 승인한 월 광고비는 일별·주별 집계와 별도로 보관한다.
let confirmedAds = new Map();
export function setConfirmedAds(entries) { confirmedAds = new Map(entries); }
// 지난 12개월에 있던 비용은 한 달을 빠뜨려도 계속 확인한다.
// 최근 두 번을 모두 0원으로 넣은 항목은 끝난 비용으로 보고 더 묻지 않는다.
export function previousCosts(month,expenses){
  const [year,m]=month.split('-').map(Number);
  const from=new Date(Date.UTC(year,m-13,1)).toISOString().slice(0,7);
  const recent=new Map();
  for(const e of expenses.filter(e=>e.month>=from&&e.month<month).sort((a,b)=>b.month.localeCompare(a.month))){
    if(!recent.has(e.category))recent.set(e.category,[]);
    recent.get(e.category).push(e.amount);
  }
  return [...recent].filter(([,v])=>!(v.length>1&&v[0]===0&&v[1]===0)).map(([category])=>category);
}

function dateList(numbers){
  const groups=[];
  for(let i=0;i<numbers.length;i++){
    const start=numbers[i];
    while(numbers[i+1]===numbers[i]+1)i++;
    groups.push(start===numbers[i]?start+'일':start+'~'+numbers[i]+'일');
  }
  return groups.join(', ');
}

// Share one calculation across the PC and mobile views. A missing sale is
// never inferred from an order or from the presence of an advertising bill.
export function monthTotals(month,days,expenses,today=new Date(Date.now()+32400000).toISOString().slice(0,10),
  expected=[],confirmation=confirmedAds.get(month)){
  const count=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate();
  const byDate=new Map(days.map(d=>[d.date,d]));
  const missing=[],ads=[],unpriced=[],conflicts=[],early=[];
  let complete=true;
  for(let n=1;n<=count;n++){
    const date=month+'-'+String(n).padStart(2,'0');
    const d=byDate.get(date);
    if(!Number.isFinite(d?.amount)){
      complete=false;
      if(date<today)missing.push(n);
    }
    if(d?.conflict)conflicts.push(n);
    if(d?.early)early.push(n);
    if(d && (Number.isFinite(d.amount)||Number.isFinite(d.margin))){
      if(!Number.isFinite(d.ad))ads.push(n);
      if(!Number.isFinite(d.margin))unpriced.push(n);
    }
  }
  const result=totals(days,expenses,complete?confirmation:undefined);
  const warnings=[];
  if(missing.length)warnings.push('판매 자료 '+dateList(missing)+' 누락');
  if(ads.length&&!result.confirmed)warnings.push('광고비 '+dateList(ads)+' 입력 누락');
  if(unpriced.length)warnings.push('판매 마진 '+dateList(unpriced)+' 입력 누락');
  if(conflicts.length)warnings.push('금액 대조 필요 '+dateList(conflicts));
  if(early.length)warnings.push('새벽 자료 확인 필요 '+dateList(early));
  const required=new Set(expected);
  if(result.missingParcel)required.add('택배비');
  if(days.length||missing.length){
    for(const category of required){
      if(!expenses.some(e=>e.category===category&&Number.isFinite(e.amount)))warnings.push(category+' 입력 누락');
    }
    if(!expenses.length&&!required.size)warnings.push('월 비용 입력 누락');
  }
  const margins=days.flatMap(d=>Number.isFinite(d.margin)?[d.margin]:
    (d.items??[]).filter(i=>i.quantity&&Number.isFinite(i.margin)).map(i=>i.margin));
  const knownMargin=margins.length?Math.round(margins.reduce((a,b)=>a+b,0)*100)/100:null;
  const estimate=knownMargin==null?null:Math.round((knownMargin-(result.ad??0)-(result.cost??0))*100)/100;
  return {...result,complete,warnings,knownMargin,estimate,final:complete&&!warnings.length?result.final:null};
}
export function totals(days,expenses=[],confirmedAd){
  const sum=(rows,key)=>rows.length && rows.every(d=>Number.isFinite(d[key])) ? rows.reduce((v,d)=>v+d[key],0):null;
  const known=days.filter(d=>d.ad!=null);
  const paired=known.filter(d=>d.margin!=null);
  const partial=paired.length?sum(paired,'margin')-sum(paired,'ad'):null;
  const margin=sum(days,'margin');
  const confirmed=Number.isFinite(confirmedAd);
  const dailyAd=sum(known,'ad');
  const ad=confirmed?confirmedAd:dailyAd;
  const net=confirmed&&margin!=null?margin-ad:days.length===paired.length?partial:null;
  const cost=sum(expenses,'amount');
  const delivery=sum(expenses.filter(e=>e.category==='택배비'),'amount');
  const missingParcel=delivery==null && days.some(d=>d.sellerSales || d.items?.some(i=>i.channel==='seller' && i.quantity));
  const final=net==null||cost==null?null:net-cost;
  return {quantity:sum(days,'quantity'),amount:sum(days,'amount'),margin,ad,dailyAd,confirmed,known:known.length,count:days.length,partial,paired:paired.length,net,delivery,missingParcel,cost,final};
}
export function weeks(m, year){
  const offset=(new Date(year,m-1,1).getDay()+6)%7, end=new Date(year,m,0).getDate();
  return Array.from({length:Math.ceil((offset+end)/7)},(_,w)=>Array.from({length:7},(_,i)=>{
    const d=1+w*7+i-offset;
    return d<1||d>end?null:d;
  }));
}
