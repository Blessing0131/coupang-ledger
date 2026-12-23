import {monthTotals,previousCosts} from './math.mjs';

const finite=Number.isFinite;
const round=v=>Math.round(v*100)/100;
const sum=values=>values.length&&values.every(finite)?round(values.reduce((a,b)=>a+b,0)):null;
const figures=(amount,cost)=>({amount,cost,margin:finite(amount)&&finite(cost)?round(amount-cost):null});
const join=(a,b)=>figures(sum([a.amount,b.amount]),sum([a.cost,b.cost]));
const parts={goods:'매입원가',fee:'수수료',shipping:'택배비',ad:'광고비',extra:'기타'};
const won=n=>finite(n)?n.toLocaleString('ko-KR')+'원':'—';
const sources={all:'합산',cp:'쿠팡',naver:'네이버'};

export function channelReport({month,today,cp,smart=[],expenses=[],confirmed}){
  const inMonth=d=>d.date.startsWith(month)&&d.date<=today;
  const sales=cp.filter(inMonth),naver=smart.filter(inMonth);
  const cpByDay=new Map(sales.map(d=>[d.date,d])),nvByDay=new Map(naver.map(d=>[d.date,d]));
  const totals=monthTotals(month,sales,expenses.filter(e=>e.month===month),today,previousCosts(month,expenses),confirmed);
  const days=[],issues={cp:[...totals.warnings],naver:[]};
  const end=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate();
  const gaps=[],needs=new Map();
  for(let i=1;i<=end;i++){
    const date=month+'-'+String(i).padStart(2,'0');
    if(date>today)break;
    const c=cpByDay.get(date),n=nvByDay.get(date);
    const cw=[],nw=[];
    if(!finite(c?.amount))cw.push('판매 자료 없음');
    else if(!finite(c.margin))cw.push('판매 마진 누락');
    if(c&&!finite(c.ad))cw.push('광고비 누락');
    if(c?.conflict)cw.push('금액 대조 필요');
    if(c?.early)cw.push('새벽 자료 확인 필요');
    if(!n){
      nw.push('판매 자료 없음');
      if(date<today)gaps.push(i);
    }else{
      for(const [key,label] of Object.entries(parts))if(!finite(n[key])){
        const reason=Object.hasOwn(n,'fee')?label:'비용 자료';
        if(!needs.has(reason))needs.set(reason,[]);
        needs.get(reason).push(i);
        nw.push(reason+' 누락');
        if(reason==='비용 자료')break;
      }
      if(n.stale)nw.push('최근 조회 실패 · 이전 자료');
      if(n.review)nw.push('주문 변경 확인');
      if(n.estimatedFee)nw.push('예상 수수료');
      if(n.open)nw.push('구매확정 전');
    }
    const cpDay=figures(c?.amount??null,finite(c?.amount)&&finite(c.margin)&&finite(c.ad)?round(c.amount-c.margin+c.ad):null);
    const nvDay=figures(n?.amount??null,n?sum(Object.keys(parts).map(k=>n[k])):null);
    days.push({date,cp:cpDay,naver:nvDay,all:join(cpDay,nvDay),cw,nw,c,n});
  }
  if(gaps.length)issues.naver.push('판매 자료 '+gaps.join(', ')+'일 없음');
  for(const [name,dates] of needs)issues.naver.push(name+' '+dates.join(', ')+'일 누락');
  if(naver.some(n=>n.stale))issues.naver.push('최근 조회 실패 · 이전 자료 포함');
  const open=naver.filter(n=>n.open).length;
  if(open)issues.naver.push('구매확정 전 주문이 있는 날 '+open+'일 · 반품되면 금액이 줄어듭니다');
  if(naver.some(n=>n.review))issues.naver.push('주문 변경·옵션 확인 필요');
  const amount=sum(sales.filter(c=>finite(c.amount)).map(c=>c.amount));
  const cpMonth={amount,margin:totals.estimate,cost:finite(amount)&&finite(totals.estimate)&&sales.every(d=>!finite(d.amount)||finite(d.margin))?round(amount-totals.estimate):null};
  // Never credit unpriced sales as profit. Show the subtotal of priced orders
  // and deduct posted daily outlays even on days with incomplete pricing.
  const priced=naver.filter(d=>finite(d.goods)&&finite(d.fee));
  const knownSales=sum(priced.map(d=>d.amount));
  const knownCost=priced.length?sum(priced.map(d=>d.goods+d.fee))+naver.reduce((s,d)=>s+(d.shipping??0)+(d.ad??0)+(d.extra??0),0):null;
  const nvMonth={...figures(knownSales,knownCost),amount:sum(naver.map(d=>d.amount))};
  if(priced.length!==naver.length)issues.naver.push('원가·수수료 확인 매출 '+won(knownSales)+'만 마진에 반영');
  const all={amount:sum([amount,nvMonth.amount]),cost:sum([cpMonth.cost,knownCost]),margin:sum([cpMonth.margin,nvMonth.margin])};
  return {days,issues,month:{cp:cpMonth,naver:nvMonth,all},totals};
}

// This component renders only fixed labels, computed numbers and ISO dates.
export function drawChannels(root,params,edit){
  const {days,issues,month,totals}=channelReport(params);
  let selected=root.dataset.source||'all';
  function draw(){
    root.dataset.source=selected;
    const warnings=Object.keys(issues).filter(k=>selected==='all'||k===selected)
      .flatMap(k=>issues[k].map(w=>sources[k]+' · '+w));
    const label=(title,value)=>'<div><small>'+title+'</small><strong>'+won(value)+'</strong></div>';
    const m=month[selected];
    const line=(k,d)=>'<p><b>'+sources[k]+'</b> '+(k==='cp'?
      '판매 마진 '+won(d.c?.margin)+' · 광고비 '+won(d.c?.ad):
      Object.entries(parts).map(([key,name])=>name+' '+won(d.n?.[key])).join(' · '))+'</p>';
    const frag=document.createElement('div');
    frag.innerHTML='<div class="profit-tabs">'+Object.entries(sources).map(([key,name])=>
      '<button type="button" data-source="'+key+'" aria-pressed="'+(selected===key)+'">'+name+'</button>').join('')+'</div>'+
      '<div class="profit-summary">'+label('월 매출',m.amount)+label(warnings.length?'확인한 월 비용':'월 비용',m.cost)+label('월 예상 마진',m.margin)+'</div>'+
      '<p>등록한 날 기준 · '+({all:'쿠팡 WING 순매출 + 네이버 결제일 순매출',cp:'쿠팡 WING 순매출',naver:'네이버 결제일 순매출'})[selected]+' · 정산 전 잠정</p>'+
      (selected==='naver'?'':'<p>쿠팡 월 비용 '+(totals.cost==null?'미입력':won(totals.cost))+(totals.confirmed?' · 월 확정 광고비 '+won(totals.ad):'')+' · 일별로 나누지 않습니다.</p>')+
      (selected==='cp'?'':'<p>네이버 일별 비용이 빠지면 그날의 마진은 보류합니다. 월 예상 마진에는 확인된 비용만 반영합니다.</p>')+
      '<div class="profit-warnings"></div>'+
      '<div class="profit-line"><b>날짜</b><b>매출</b><b>비용</b><b>예상 마진</b></div>'+
      [...days].reverse().map(d=>{
        const v=d[selected];
        const notes=[...(selected==='naver'?[]:d.cw.map(w=>'쿠팡 '+w)),...(selected==='cp'?[]:d.nw.map(w=>'네이버 '+w))];
        return '<details class="profit-row"><summary><span class="profit-line"><b>'+Number(d.date.slice(-2))+'일</b><span>'+won(v.amount)+'</span><span>'+won(v.cost)+'</span><strong>'+won(v.margin)+'</strong></span>'+
          (notes.length?'<small>'+notes.join(' · ')+'</small>':'')+'</summary>'+
          (selected==='naver'?'':line('cp',d))+(selected==='cp'?'':line('naver',d))+
          (edit&&d.n&&selected!=='cp'?'<button type="button" data-edit="'+d.date+'">네이버 비용 입력</button>':'')+'</details>';
      }).join('');
    for(const msg of warnings){
      const p=document.createElement('p');
      p.textContent=msg;
      frag.querySelector('.profit-warnings').append(p);
    }
    for(const b of frag.querySelectorAll('[data-source]'))b.onclick=()=>{selected=b.dataset.source;draw();};
    for(const b of frag.querySelectorAll('[data-edit]'))b.onclick=()=>edit(b.dataset.edit);
    root.replaceChildren(frag);
  }
  draw();
}
