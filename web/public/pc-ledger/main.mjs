import {drawChannels} from './channels.mjs';
import {setConfirmedAds,totals,monthTotals,weeks,previousCosts} from './math.mjs';
const $=s=>document.querySelector(s), main=$('#view'),dialog=$('dialog');
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt=v=>v==null?'—':Number(v).toLocaleString('ko-KR');
const won=v=>v==null?'—':fmt(v)+'원';
const sign=v=>v==null?'':v>0?'pos':v<0?'neg':'';
const md=d=>+d.date.slice(8);
const ym=m=>selectedYear+'-'+String(m).padStart(2,'0');
const adName={manualAd:'직접 입력',center:'광고센터',report:'광고 보고서',archiveAd:'기존 엑셀'};
const months=Array.from({length:12},(_,i)=>i+1);
const selected=new URLSearchParams(location.search).get('month');
const validMonth=m=>typeof m==='string' && m>='2026-01' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const currentMonthDate=()=>new Date(Date.now()+9*3600_000).toISOString().slice(0,10);
const currentMonth=()=>currentMonthDate().slice(0,7);
const monthKey=validMonth(selected)?selected:currentMonth();
let data,confirmedMonths=[],selectedYear=Number(monthKey.slice(0,4)),month=Number(monthKey.slice(-2)),tab='daily';
let followToday=!validMonth(selected);
function yearPicker(){
 const current=Number(currentMonth().slice(0,4));
 const years=new Set([2026,2027,selectedYear,current]);
 for(const key of [...[...data.rows,...(data.smart??[]),...(data.pending??[])].map(d=>d.date.slice(0,7)),...data.expenses.map(e=>e.month),...confirmedMonths]) {
  if(validMonth(key)) years.add(Number(key.slice(0,4)));
 }
 return '<select aria-label="연도 선택" id="ledger-year">'+[...years].sort((a,b)=>b-a).map(y=>
   '<option value="'+y+'"'+(y===selectedYear?' selected':'')+'>'+y+'년</option>').join('')+'</select>';
}
const ofMonth=m=>data.rows.filter(d=>d.date.startsWith(ym(m)));
const estimateDays=m=>[...ofMonth(m),...(data.pending??[]).filter(d=>d.date.startsWith(ym(m)))];
const fees=m=>data.expenses.filter(e=>e.month===ym(m));
const metrics=['순판매량','순매출','판매 마진','광고비','광고 차감 마진'];
function values(t){
 return [fmt(t.quantity)+'개',fmt(t.amount),fmt(t.margin),t.ad==null?'미입력':fmt(t.ad),t.net==null?'미확정':fmt(t.net)].map((v,i)=>'<span class="'+(i===4?sign(t.net):'')+'">'+v+'</span>').join('');
}
function title(h,note){
 return '<div class="heading">'+(tab==='options'?'':yearPicker())+'<h1>'+h+'</h1><span>'+note+'</span></div>';
}
function table(head,rows){return '<div class="scroll"><table><thead><tr>'+head.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'}
function dayCell(d,n){
 if(!n)return '<div class="empty"></div>';
 if(!d){
  const order=(data.tentative??[]).find(r=>r.date===ym(month)+'-'+String(n).padStart(2,'0'));
  return order?'<div class="empty tentative"><b>'+n+' <small>주문 잠정</small></b><span>'+fmt(order.quantity)+'</span><span>'+fmt(order.amount)+'</span></div>':
   '<div class="empty"><b>'+n+'</b></div>';
 }
 return '<button class="day" data-day="'+esc(d.date)+'" aria-label="'+month+'월 '+n+'일 판매 상세"><b>'+n+(d.manual?' <small>수기</small>':'')+'</b>'+values({...d,net:d.ad==null||d.margin==null?null:d.margin-d.ad})+'</button>';
}
function calendar(days){
 const head=['항목','월','화','수','목','금','토','일','주차 합계'];
 let html='<div class="cal">'+head.map(h=>'<div class="dow">'+h+'</div>').join('');
 weeks(month,selectedYear).forEach((week,w)=>{
  const rows=days.filter(d=>week.includes(md(d))),t=totals(rows);
  html+='<div class="labels"><b>날짜</b>'+metrics.map(k=>'<span>'+k+'</span>').join('')+'</div>';
  html+=week.map(n=>dayCell(rows.find(d=>md(d)===n),n)).join('');
  html+='<div class="week"><b>'+(w+1)+'주차'+(rows.length&&(t.known<t.count||rows.length<week.filter(Boolean).length)?' · 일부':'')+'</b>'+(rows.length?values(t):'')+'</div>';
 });
 return html+'</div>';
}
const dayBefore=day=>new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
const statuses={failed:'수집 실패',conflict:'대조 필요',off:'연결 필요',early:'잠정',ok:'확인',unknown:'미확인'};
function recent(){
 const today=currentMonthDate(),yesterday=dayBefore(today),checks=data.checks;
 const label=(value,kind,day)=>{
  const status=day===checks?.day?checks[kind]?.status:null;
  const flag=['failed','conflict'].includes(status)?statuses[status]:'';
  if(value==null)return flag||'자료 없음';
  return won(value)+(flag?'<small>'+flag+' · 저장값</small>':'');
 };
 const line=(day,title)=>{
  const sale=data.rows.find(r=>r.date===day);
  const ad=(sale??data.pending?.find(r=>r.date===day))?.ad;
  const order=(data.tentative??[]).find(r=>r.date===day);
  const sales=sale||!order?label(sale?.amount,'wing',day):won(order.amount)+'<small>주문 잠정'+(order.partial?' · 덜 모임':'')+'</small>';
  return '<button class="pulse-row" data-brief="'+day+'"><span>'+title+'<small>'+day.slice(5).replace('-','/')+
   '</small></span><b>'+sales+'</b><b>'+label(ad,'ads',day)+'</b></button>';
 };
 const last=checks?.wing?.lastSuccess;
 return '<section class="pulse" aria-label="오늘과 어제"><div class="pulse-row"><strong>일별</strong><span>WING 순매출</span><span>광고비</span></div>'+
  line(today,'오늘 · 잠정')+line(yesterday,'어제')+
  '<button class="pulse-link" data-help="status">'+(last?'판매 확인 '+time(last):'판매 수집 시각 미확인')+' · 수집 상태 보기 ›</button></section>';
}
function help(topic){
 const c=data.checks;
 const list=monthTotals(ym(month),estimateDays(month),fees(month),currentMonthDate(),previousCosts(ym(month),data.expenses)).warnings;
 const status=(title,label,last)=>'<p><b>'+title+' · '+esc(label)+'</b><small>마지막 성공 '+(last?time(last):'미확인')+'</small></p>';
 const api={0:'확인',10:'최근 조회 유지',11:'설정 필요',12:'일부 미확인',13:'수집 실패',14:'웹 전송 실패',15:'작업 중',16:'연결 필요',18:'반복 요청 생략'};
 const info=c?'<p>확인 대상 '+esc(c.day)+'</p>'+status('쿠팡 API',api[c.api]??'미확인',c.apiSuccess)+
   status('WING 판매',statuses[c.wing?.status]??'미확인',c.wing?.lastSuccess)+
   status('광고센터',statuses[c.ads?.status]??'미확인',c.ads?.lastSuccess):'<p>수집 상태가 전송되지 않았습니다.</p>';
 openDetail(topic==='status'?'자료 수집 상태':'누락 해결 방법',
  (topic==='status'?info:'<div class="notice">'+list.map(w=>'<div>'+esc(w)+'</div>').join('')+'</div>')+
  '<h3>사무실 PC 장부에서 확인</h3><p>어제 자료는 <b>어제 자료 다시 가져오기</b>를 누르세요. 연결이 만료되면 로그인 화면을 다시 연결합니다.</p>'+
  '<p>지난 날짜는 해당 월의 WING 엑셀과 광고 파일을 등록하세요. 마진은 날짜 선택 후 <b>이날 마진·광고비 수정</b>에서 보완합니다.</p>'+
  '<p><b>금액 대조 필요</b>는 새로 받은 금액이 저장된 금액과 다른 날입니다. PC 장부 위쪽 <b>금액 대조</b>에서 맞는 금액을 고르세요. <b>새벽 자료 확인 필요</b>는 하루가 다 집계되기 전에 받은 금액을 아직 다시 확인하지 못한 날입니다.</p>'+
  '<p>월세·택배비 등은 <b>고정비·부대비 수정</b>에서 해당 월과 항목을 선택해 저장하세요. 지출이 없으면 0원을 입력합니다. 두 번 이어서 0원이면 끝난 비용으로 보고 더 묻지 않습니다.</p>'+
  '<p>저장 후 PC에서 <b>지금 반영</b>을 누르세요. 휴대폰은 읽기 전용입니다.</p>');
}
function profit(){
 const previous=$('#channels')?.dataset.source;
 main.innerHTML=title(month+'월 통합 손익','PC에서 공유한 자료')+
  '<div class="months">'+months.map(m=>'<button data-month="'+m+'" aria-pressed="'+(m===month)+'">'+m+'월</button>').join('')+'</div>'+
  '<div id="channels" class="profit"></div>';
 if(previous)$('#channels').dataset.source=previous;
 drawChannels($('#channels'),{month:ym(month),today:currentMonthDate(),cp:estimateDays(month),smart:data.smart,expenses:data.expenses});
}
function smartMonth(){
 const rows=(data.smart??[]).filter(d=>d.date.startsWith(ym(month)));
 if(!rows.length)return '';
 const sum=totals(rows);
 return '<details class="smart"><summary>스마트스토어 · '+won(sum.amount)+' · '+fmt(sum.quantity)+'개</summary>'+
 '<p>공유한 결제일 '+rows.length+'일의 순매출입니다. 위 쿠팡 수치와 별도입니다. 두 채널은 통합 손익에서 함께 확인하세요.</p>'+
 table(['결제일','순수량','순매출'],rows.map(r=>[esc(r.date),fmt(r.quantity),won(r.amount)]))+'</details>';
}
function daily(){
 const days=ofMonth(month),expenses=fees(month),t=monthTotals(ym(month),estimateDays(month),expenses,currentMonthDate(),previousCosts(ym(month),data.expenses));
 const missing=days.filter(d=>d.ad==null).map(md);
 const paired=days.filter(d=>d.ad!=null&&d.margin!=null);
 const scope=paired.length&&paired.every((d,i)=>md(d)===i+1)?(paired.length===1?'1일':'1~'+paired.length+'일'):t.paired+'일분';
 const card=(label,num,sub,cls='')=>'<div><span>'+label+'</span><strong class="'+cls+'">'+won(num)+'</strong><small>'+sub+'</small></div>';
 const sources=Object.entries(adName).map(([k,v])=>[v,days.filter(d=>d.adSource===k).length]).filter(x=>x[1]).map(([n,v])=>n+' '+v+'일').join(' · ');
 main.innerHTML=(ym(month)===currentMonth()?recent():'')+title(month+'월 일별 마진','판매 '+days.length+'일 · 광고비 '+t.known+'일')+
 (!days.length?'<p class="notice">'+ym(month)+' 판매 자료가 없습니다.</p>':'')+

 '<section class="cards">'+card('WING 순매출',totals(days).amount,'순판매량 '+fmt(totals(days).quantity)+'개')+card('판매 마진',t.knownMargin,t.margin==null?'계산 가능한 항목':'광고비 차감 전')+card('광고비',t.ad,t.confirmed?'월 금액 확정':t.known+'일 합계')+
 card('광고 차감 마진',t.net??t.partial,t.confirmed?'월 광고비 차감':t.net!=null?'등록 판매일':scope+'만 계산',sign(t.net??t.partial))+
 card('월 예상 마진',t.estimate,t.estimate==null?'계산할 판매 마진 없음':'입력된 금액 기준 · 월 비용 '+(t.cost==null?'미입력':won(t.cost)),sign(t.estimate))+'</section>'+
 (t.warnings.length?'<button class="notice remedy" data-help="missing"><b>누락 확인 · 해결 방법 ›</b>'+t.warnings.map(w=>'<span>'+esc(w)+'</span>').join('')+'</button>':'')+
 (t.confirmed?'<p class="notice"><b>월 광고비 확정</b> '+won(t.ad)+'을 월 판매 마진에서 차감했습니다.'+
 (missing.length?' 일별 광고비가 없는 '+missing.join(', ')+'일은 일별·주별 손익만 미확정입니다.':'')+
 (t.dailyAd!==t.ad?' 현재 일별 합계는 '+won(t.dailyAd)+'입니다.':'')+'</p>':'')+
 '<div class="months">'+months.map(m=>'<button data-month="'+m+'" aria-pressed="'+(m===month)+'">'+m+'월</button>').join('')+'</div>'+
 smartMonth()+'<div class="legend"><span>날짜를 누르면 판매 상품을 볼 수 있습니다.</span><span>단위 원 · 월요일 시작</span></div>'+calendar(days)+
 '<p class="note">광고비 출처　'+(sources||'자료 없음')+'<br>판매 마진은 PC 장부에 저장한 수기 금액이 우선입니다. 빈 날짜는 판매 자료가 없습니다.'+((data.tentative??[]).some(d=>d.date.startsWith(ym(month)))?'<br>주문 잠정은 API 주문 기준 금액이며 위 합계와 마진에 넣지 않았습니다. 로켓그로스는 취소가 빠지지 않아 실제보다 많을 수 있습니다.':'')+'</p>'+
 '<button class="outline" data-fee="'+month+'">월 비용 내역 보기</button>';
}
function year(){
 const rows=months.map(m=>{
 const days=ofMonth(m),t=monthTotals(ym(m),estimateDays(m),fees(m),currentMonthDate(),previousCosts(ym(m),data.expenses));
 return ['<button class="link" data-month="'+m+'">'+m+'월</button>',fmt(totals(days).quantity),fmt(totals(days).amount),fmt(t.knownMargin),fmt(t.ad)+(t.confirmed?'<small class="pos">월 확정</small>':''),t.known+'/'+days.length,fmt(t.net),'<button class="link" data-fee="'+m+'">'+(t.cost==null?'미입력':fmt(t.cost))+'</button>',fmt(t.delivery),'<strong class="'+sign(t.estimate)+'">'+fmt(t.estimate)+'</strong>'+(t.warnings.length?'<small>누락 확인</small>':'')];
 });
 main.innerHTML=title('월별 손익','금액 단위 원')+table(['월','순판매량','순매출','판매 마진','광고비','광고일/판매일','광고 차감','월 비용','월 택배비','월 예상 마진'],rows)+'<p class="note">월을 누르면 달력이 열리고, 월 비용을 누르면 세부 항목을 확인할 수 있습니다.<br>‘월 확정’은 일별 자료가 없는 날에도 지정한 월 광고비를 한 번만 차감합니다. 그 외에는 입력한 날짜의 광고비만 합산합니다. PC에서 입력한 월 택배비는 월 비용에 포함돼 한 번만 차감됩니다.</p>';
}
function options(){
 main.innerHTML=title('옵션별 마진','적용 내역 '+data.rates.length+'건')+'<input type="search" aria-label="상품명 또는 옵션 ID 검색" placeholder="상품명 또는 옵션 ID 검색"><div id="rates"></div>';
 function filter(q){
 const rows=data.rates.filter(r=>(r.id+' '+r.name+' '+r.grade).toLowerCase().includes(q.trim().toLowerCase())).map(r=>[esc(r.name),esc(r.id),esc(r.grade||'—'),esc(r.from),'<b class="'+sign(r.unitMargin)+'">'+won(r.unitMargin)+'</b>'+(r.sellerUnitMargin!=null&&r.sellerUnitMargin!==r.unitMargin?'<small>판매자배송 '+won(r.sellerUnitMargin)+'</small>':'')]);
 $('#rates').innerHTML=rows.length?table(['상품명','옵션 ID','등급','적용일','개당 마진'],rows):'<p>일치하는 옵션이 없습니다.</p>';
 }
 $('input').oninput=e=>filter(e.target.value);filter('');
}
function openDetail(h,content){
 $('#detail').innerHTML='<h2 id="dialog-title">'+h+'</h2>'+content;
 dialog.showModal();dialog.scrollTop=0;
}
function showDay(date){
 const d=data.rows.find(r=>r.date===date);
 if(!d)return;
 const items=[...d.items].sort((a,b)=>b.amount-a.amount);
 const rows=items.map(i=>[esc(i.name||'상품명 미등록')+'<small>'+esc(i.id)+' · '+({seller:'판매자배송',growth:'로켓그로스'}[i.channel]??'판매방식 미확인')+' '+esc(i.grade)+'</small>',fmt(i.quantity)+'개',won(i.amount),won(i.unitMargin),won(i.margin)]);
 const cancels=items.filter(i=>i.cancelQuantity||i.cancelAmount);
 const net=d.ad==null||d.margin==null?null:d.margin-d.ad;
 openDetail(Number(date.slice(5,7))+'월 '+md(d)+'일 판매 상세',
 '<p>'+fmt(d.quantity)+'개 · 순매출 '+won(d.amount)+' · 판매 마진 <b>'+won(d.margin)+'</b></p>'+
 (rows.length?table(['상품 · 옵션 ID','순판매량','순매출','개당 마진','판매 마진'],rows):'<p class="notice">'+(d.trimmed?'오래된 날이라 휴대폰에는 하루 합계만 있습니다. 상품별 내역은 PC 장부에서 보세요.':d.amount||d.quantity?'상품별 자료가 없어 일별 합계만 표시합니다.':'판매 내역이 없습니다.')+'</p>')+
 (d.early?'<p class="notice">새벽에 받은 잠정 금액입니다. PC 장부에서 다시 확인하면 확정됩니다.</p>':'')+
 (d.conflict?'<p class="notice">새로 받은 금액이 저장된 금액과 다릅니다. PC 장부의 금액 대조에서 확인하세요.</p>':'')+
 (d.manual?'<p class="notice">직접 입력한 판매 마진을 적용했습니다. 자동 계산액 '+won(d.auto)+'</p>':'')+
 '<p>광고비 '+(d.ad==null?'미입력':won(d.ad)+' ('+adName[d.adSource]+')')+' · 광고 차감 마진 <b class="'+sign(net)+'">'+(net==null?'미확정':won(net))+'</b></p>'+
 (d.adDifference!=null?'<p>광고센터 − 상세 보고서 '+won(d.adDifference)+'</p>':'')+
 (cancels.length?'<h3>취소 내역</h3>'+table(['옵션 ID','취소 수량','취소 금액'],cancels.map(i=>[esc(i.id),fmt(i.cancelQuantity),won(i.cancelAmount)])):'')+
 '<p class="note">'+esc(d.source)+(d.book?' · 기존 엑셀 마진':'')+'</p>');
}
function showFees(m){
 const entries=fees(m),t=monthTotals(ym(m),estimateDays(m),entries,currentMonthDate(),previousCosts(ym(m),data.expenses));
 openDetail(m+'월 비용 내역',entries.length?table(['비용 항목','금액'],[...entries.map(e=>[esc(e.category),won(e.amount)]),['합계',won(t.cost)]])+(t.delivery!=null?'<p>직접 입력한 월 택배비 '+won(t.delivery)+'은 월 비용 합계에 포함됩니다.</p>':''):'<p>아직 입력한 비용이 없습니다.</p>');
 const body=$('#detail');
 if(body)body.insertAdjacentHTML('beforeend','<p>월 예상 마진 <b>'+won(t.estimate)+'</b></p>'+t.warnings.map(w=>'<div>'+esc(w)+'</div>').join(''));
}
document.addEventListener('change',event=>{
 if(event.target.id!=='ledger-year')return;
 selectedYear=Number(event.target.value);
 followToday=false;
 render();
});
function render(){
 document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===tab)));
 ({daily,year,options,profit})[tab]();
 history.replaceState(null,'','?month='+ym(month)+'#'+tab+'-'+month);
 const orders=$('#orders');
 if(orders && location.protocol==='https:'){
  orders.hidden=false;
  orders.href='/daily?view=orders&month='+ym(month);
 }
}
document.addEventListener('click',event=>{
 const b=event.target.closest('button');if(!b||!data)return;
 const a=b.dataset;
 if(b.id==='close')dialog.close();
 if(a.help)help(a.help);
 if(a.brief){
  if(data.rows.some(r=>r.date===a.brief))showDay(a.brief);
  else help('status');
 }
 if(a.day)showDay(a.day);
 if(a.fee)showFees(+a.fee);
 if(a.month||a.tab){tab=a.tab||(tab==='profit'?'profit':'daily');if(a.month){month=+a.month;followToday=false;}render();window.scrollTo(0,0)}
});
dialog.onclick=e=>{if(e.target===dialog)dialog.close()};

const sync=$('#sync');
let checking=false, lastDay='', version='';
const time=iso=>new Date(iso).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
async function refresh(){
 if(document.hidden || dialog.open || checking)return;
 checking=true;
 try{
  const res=await fetch('/api/pc-ledger',{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(20000)});
  if(res.type==='opaqueredirect'||res.status===401){
   location.replace('/login?pc=1&month='+ym(month));
   return;
  }
  if(!res.ok)throw Error(String(res.status));
  const snapshot=await res.json();
  if(snapshot.version!==1||!Array.isArray(snapshot.data?.rows)||!snapshot.data.rows.length||
     !Array.isArray(snapshot.data.rates)||!Array.isArray(snapshot.data.expenses)||
     !Array.isArray(snapshot.confirmations)||new Date(snapshot.updatedAt).toISOString()!==snapshot.updatedAt||
     snapshot.updatedAt<version)throw Error();
  if(dialog.open)return;
  const now=currentMonth();
  const rolled=followToday && ym(month)!==now;
  if(rolled){selectedYear=Number(now.slice(0,4));month=Number(now.slice(-2));}
  if(version!==snapshot.updatedAt || rolled || lastDay!==currentMonthDate()){
   if(!data){
    const link=location.hash.match(/^#(year|options|daily|profit)-([0-9]{1,2})$/);
    if(link&&months.includes(+link[2])){tab=link[1];if(!validMonth(selected)){month=+link[2];followToday=false;}}
   }
   const input=$('input'), query=input?.value, focus=input&&document.activeElement===input;
   setConfirmedAds(snapshot.confirmations);
   confirmedMonths=snapshot.confirmations.map(([m])=>m);
   data=snapshot.data;
   render();
   if(query!=null&&$('input')){
    $('input').value=query;
    $('input').dispatchEvent(new Event('input'));
    if(focus)$('input').focus({preventScroll:true});
   }
   lastDay=currentMonthDate();
   version=snapshot.updatedAt;
  }
  sync.textContent=snapshot.demo?'연습용 가짜 데이터':'읽기 전용 · 반영 '+time(version);
 }catch(error){
  sync.textContent=version?'연결 확인 필요 · 마지막 반영 '+time(version):'연결 확인 필요';
  if(!data){
   main.textContent=error.message==='403'?'이 계정에는 장부 조회 권한이 없습니다. 장부 소유자 계정으로 로그인하세요.':
     error.message==='503'?'서버에서 저장본을 읽지 못했습니다. PC 자료는 유지됩니다. 1분 후 다시 시도합니다.':
     '장부를 불러오지 못했습니다. 1분 후 다시 시도합니다.';
   const retry=document.createElement('button');
   retry.className='outline';
   retry.textContent='지금 다시 확인';
   retry.onclick=()=>{retry.disabled=true;void refresh()};
   main.append(document.createElement('br'),retry);
  }
 }finally{checking=false}
}
void refresh();
setInterval(refresh,60000);
document.addEventListener('visibilitychange',refresh);
dialog.addEventListener('close',refresh);
