// 2026-12-22 검증 보고서(bd06047)에서 찾은 문제가 다시 생기지 않는지 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {openStore} from './store.mjs';
import {smartAction,smartCosts,smartDay,smartSummary,smartView,smartScope} from './smartstore.mjs';
import {startYesterday} from './yesterday.mjs';
import {conflictFile,openConflicts,unresolved} from './conflicts.mjs';
import {monthTotals,previousCosts} from '../public/pc-ledger/math.mjs';
import {channelReport} from '../public/pc-ledger/channels.mjs';
import {startNaver} from './naver.mjs';
import {startInbox} from './inbox.mjs';
import {previewFile,priceDays} from './ledger.mjs';
import {prepare} from './prepare-online.mjs';
import {fitSnapshot,maxBytes,startOnlineSync} from './online-sync.mjs';
import {startLedger} from './server.mjs';
import {autoBackup} from './ledger-files.mjs';
import {ordersPath,salesGaps} from './gaps.mjs';

const folderFor=()=>{
  const folder=mkdtempSync(join(tmpdir(),'ledger-review-'));
  // Windows는 열린 장부를 지우지 못한다. 모든 시험이 장부를 닫은 뒤에 지운다.
  process.on('exit',()=>rmSync(folder,{recursive:true,force:true}));
  return folder;
};
process.setMaxListeners(0);
const date='2027-01-01';
const sheet=(amount,quantity=1)=>[['판매일','옵션 ID','상품명','판매방식','주문','매출(원)','판매량','총 매출(원)','총 판매수','총 취소 금액(원)','총 취소된 상품수','즉시 취소된 상품수'],
  [date,'1','가상','판매자배송',1,amount,quantity,amount,quantity,0,0,0]];

test('네이버 공유 표시와 실제 전송 범위는 모든 선택 순서에서 같다',t=>{
  const table=(share,won=24000)=>smartDay('결제일,상품주문번호,상품번호,순수량,순매출\n'+date+',1,11,2,'+won,date,share);
  const run=steps=>{
    const folder=folderFor(t);
    for(const [kind,share,won] of steps){
      const prior=(()=>{try{return smartAction(folder,'preview',table(share,won));}catch{return null;}})();
      if(kind==='table')smartAction(folder,'save',table(share,won),prior??null);
      else smartCosts(folder,{date,revision:smartView(folder).revision,units:{},goods:8000,fee:0,shipping:0,ad:0,share});
    }
    const [shown]=smartSummary(folder),[sent]=smartView(folder,true).days,[pc]=smartView(folder).days;
    assert.equal(shown.scope,!sent?'none':Object.hasOwn(sent,'goods')?'profit':'sales');
    assert.equal(pc.scope,shown.scope);
    return shown.scope;
  };
  assert.equal(run([['table',false]]),'none');
  assert.equal(run([['table',true]]),'sales');
  assert.equal(run([['table',true],['cost',true]]),'profit');
  assert.equal(run([['table',false],['cost',true]]),'profit');
  assert.equal(run([['table',true],['cost',false]]),'none');
  // 손익까지 공유한 날을 PC 전용으로 다시 등록하면, 내용이 같아도 실제로 꺼진다.
  assert.equal(run([['table',false],['cost',true],['table',false]]),'none');
  assert.equal(run([['table',true],['cost',true],['table',false,30000]]),'none');
  assert.equal(run([['table',true],['cost',false],['table',true]]),'sales');
  const folder=folderFor(t);
  smartAction(folder,'save',table(false),null);
  smartCosts(folder,{date,revision:0,units:{},share:true});
  assert.deepEqual(smartScope(folder,table(false)),{scope:'none',changed:true});
});

test('네이버 비용은 화면이 받은 번호로 몇 번이든 이어서 고칠 수 있고, 오래된 화면은 막는다',t=>{
  const folder=folderFor(t);
  smartAction(folder,'save',smartDay('결제일,상품주문번호,상품번호,순수량,순매출\n'+date+',1,11,2,24000',date,false),null);
  for(let i=1;i<=5;i++)smartCosts(folder,{date,revision:smartView(folder).revision,units:{},goods:1000*i,share:false});
  assert.equal(smartView(folder).days[0].goods,5000);
  assert.throws(()=>smartCosts(folder,{date,revision:4,units:{},goods:1,share:false}),/다른 창/);
});

function yesterdayFixture(t){
  const folder=folderFor(t),store=openStore(join(folder,'daily.sqlite3'));
  t.after(()=>store.close());
  const env={folder,store,stamp:Date.parse('2027-01-02T09:00:00+09:00'),amount:63000};
  const browser={connected:async()=>true,finish:async()=>{},close:async()=>{},
    get:async kind=>{if(kind==='ads')throw Error('off');return {bytes:Buffer.from('x')};}};
  env.start=()=>startYesterday({folder,store,browser,api:async()=>0,now:()=>env.stamp,decode:async()=>sheet(env.amount)});
  return env;
}
const cost=[{month:'2027-01',category:'월세',amount:0}];
const month=list=>monthTotals('2027-01',Array.from({length:31},(_,i)=>{
  const day='2027-01-'+String(i+1).padStart(2,'0');
  return {date:day,amount:1000,margin:100,ad:0,...(list.some(r=>r.date===day)&&{conflict:true})};
}),cost,'2027-02-01');

test('금액이 다른 날은 다음 날이 되어도 월 경고에 남고, 고르면 풀린다',async t=>{
  const env=yesterdayFixture(t);
  const {wingDay}=await import('./wing.mjs');
  env.store.save(wingDay(sheet(101000),date),null);
  let job=env.start();
  assert.match((await job.run()).wing,/직접 대조/);
  await job.close();
  env.stamp+=86400000;
  const open=()=>unresolved(env.folder,env.store,null);
  assert.deepEqual(open().map(r=>[r.kind,r.date,r.stored,r.seen]),[['wing',date,101000,63000]]);
  assert.deepEqual(month(open()).warnings,['금액 대조 필요 1일']);
  assert.equal(month(open()).final,null);
  assert.equal(env.store.get(date).amount,101000);
  openConflicts(env.folder).choose(env.store,null,{kind:'wing',date,choice:'new'});
  assert.equal(env.store.get(date).amount,63000);
  assert.deepEqual(open(),[]);
  assert.equal(month(open()).final,3100);
});
test('기존 금액을 유지하기로 한 값은 다시 묻지 않고, 다른 값이 오면 다시 묻는다',async t=>{
  const env=yesterdayFixture(t);
  const {wingDay}=await import('./wing.mjs');
  env.store.save(wingDay(sheet(101000),date),null);
  const job=env.start();
  t.after(()=>job.close());
  await job.run();
  openConflicts(env.folder).choose(env.store,null,{kind:'wing',date,choice:'keep'});
  assert.match((await job.run('retry')).wing,/확인 완료/);
  assert.equal(env.store.get(date).amount,101000);
  env.amount=64000;
  assert.match((await job.run('retry')).wing,/직접 대조/);
  assert.equal(unresolved(env.folder,env.store,null)[0].seen,64000);
  // 파일을 직접 다시 등록해 저장값이 바뀌면 저절로 풀린다.
  env.store.save(wingDay(sheet(64000),date),env.store.get(date));
  assert.deepEqual(unresolved(env.folder,env.store,null),[]);
});
test('오전 8시 전 자동값만 바꾸고, 그사이 사람이 고친 값은 지킨다',async t=>{
  const {wingDay}=await import('./wing.mjs');
  for(const edited of [false,true]){
    const env=yesterdayFixture(t);
    env.stamp=Date.parse('2027-01-02T01:00:00+09:00');env.amount=101000;
    const job=env.start();
    await job.run();
    assert.equal(env.store.get(date).amount,101000);
    if(edited)env.store.save(wingDay(sheet(90000),date),env.store.get(date));
    env.stamp=Date.parse('2027-01-02T08:30:00+09:00');env.amount=63000;
    await job.run();
    assert.equal(env.store.get(date).amount,edited?90000:63000);
    assert.equal(unresolved(env.folder,env.store,null).length,edited?1:0);
    await job.close();
  }
});

test('한 달 빠뜨린 비용은 그다음 달에도 묻고, 두 번 0원이면 끝난 것으로 본다',()=>{
  const e=(month,amount,category='월세')=>({month,category,amount});
  assert.deepEqual(previousCosts('2026-12',[e('2026-10',500000)]),['월세']);
  assert.deepEqual(previousCosts('2026-12',[e('2026-10',500000),e('2026-11',0)]),['월세']);
  assert.deepEqual(previousCosts('2026-12',[e('2026-11',0),e('2026-09',500000),e('2026-10',0)]),[]);
  assert.deepEqual(previousCosts('2026-12',[e('2025-12',1)]),['월세']);
  assert.deepEqual(previousCosts('2026-12',[e('2025-11',1),e('2026-12',1),e('2027-01',1)]),[]);
});

const secret=()=>randomUUID();
function naverFixture(t,{today='2027-02-01',orders={},fail={}}={}){
  const folder=folderFor(t),env={folder,today,orders,fail,calls:[]};
  const order=(day,o)=>({productOrderId:o.id,content:{order:{paymentDate:day+'T10:00:00+09:00'},productOrder:{
    productOrderId:o.id,merchantChannelId:'1',productId:'456',productOrderStatus:o.status??'DELIVERED',claimStatus:o.claim,
    initialQuantity:1,remainQuantity:o.qty??1,remainPaymentAmount:o.won??100000,paymentCommission:0,expectedSettlementAmount:o.won??100000}}});
  let vaultValue={share:true};
  env.runner=startNaver({folder,changed:()=>{},pause:async()=>{},now:()=>Date.parse(env.today+'T12:00:00+09:00'),
    vault:{exists:()=>!!vaultValue,read:async()=>vaultValue,save:async v=>{vaultValue=v;},clear:async()=>{vaultValue=null;}},
    client:()=>async day=>{
      env.calls.push(day);
      if(env.fail[day])throw env.fail[day];
      return (env.orders[day]??[]).map(o=>order(day,o));
    }});
  return env;
}
test('구매확정 전 주문이 있는 결제일은 7일이 지나도 다시 조회하고 잠정으로 표시한다',async t=>{
  const env=naverFixture(t,{today:'2027-01-02',orders:{[date]:[{id:'1'}]}});
  await env.runner.run({action:'auto'});
  assert.equal(smartView(env.folder,true).days.find(d=>d.date===date).open,true);
  // 1월 20일: 반품이 끝났다.
  env.today='2027-01-20';env.calls=[];
  env.orders[date]=[{id:'1',status:'RETURNED',qty:0,won:0}];
  await env.runner.run({action:'auto'});
  assert.ok(env.calls.includes(date));
  const day=smartView(env.folder,true).days.find(d=>d.date===date);
  assert.equal(day.amount,0);
  assert.equal(day.open,undefined);
  env.today='2027-01-21';env.calls=[];
  await env.runner.run({action:'auto'});
  assert.equal(env.calls.includes(date),false);
});
test('잠정 주문은 통합 손익에 알리고, 회수만 끝난 반품은 아직 미완료다',async t=>{
  const env=naverFixture(t,{today:'2027-01-02',orders:{[date]:[{id:'1',status:'PURCHASE_DECIDED',claim:'COLLECT_DONE'}]}});
  await env.runner.run({action:'auto'});
  const smart=smartView(env.folder,true).days;
  assert.match(channelReport({month:'2027-01',today:'2027-01-02',cp:[],smart}).issues.naver.join(' '),/구매확정 전 주문이 있는 날 1일/);
});
test('네이버 하루의 형식 오류는 그 날짜만 건너뛰고 다음 자동 조회 때 다시 본다',async t=>{
  const {InputError}=await import('./wing.mjs');
  const env=naverFixture(t,{today:'2027-01-20',fail:{'2027-01-19':new InputError('응답 확인')}});
  await env.runner.run({action:'auto'});
  assert.equal(env.calls.length,8);
  assert.equal(smartView(env.folder).days.length,7);
  assert.deepEqual(env.runner.status().outstanding,['2027-01-19']);
  assert.match(env.runner.status().message,/2027-01-19 · 응답 확인/);
  env.fail={};env.today='2027-01-29';env.calls=[];
  await env.runner.run({action:'auto'});
  assert.ok(env.calls.includes('2027-01-19'));
  assert.deepEqual(env.runner.status().outstanding,[]);
});
test('호출 한도와 인증 실패, 연달은 실패는 나머지 날짜를 더 부르지 않는다',async t=>{
  const {InputError}=await import('./wing.mjs');
  const env=naverFixture(t,{today:'2027-01-20',fail:{'2027-01-19':new InputError('네이버 호출 한도에 도달했습니다. 잠시 후 다시 시도하세요.')}});
  await env.runner.run({action:'auto'});
  assert.equal(env.calls.length,1);
  assert.equal(env.runner.status().outstanding.length,8);
  const down=naverFixture(t,{today:'2027-01-20'});
  for(let i=1;i<=20;i++)down.fail['2027-01-'+String(i).padStart(2,'0')]=Error(secret());
  await down.runner.run({action:'auto'});
  assert.equal(down.calls.length,3);
});

test('자동 광고 등록은 오늘 줄을 빼고, 다른 금액인 날짜만 보류한다',async t=>{
  const settings={rates:[],expenses:[],center:{'2027-01-02':35000},report:{}};
  const csv=Buffer.from('날짜,집행 광고비(원)\n2027-01-02,36000\n2027-01-03,28000\n2027-01-04,4000');
  const auto=await previewFile(csv,'center',settings,'2027-01-04',undefined,true);
  assert.deepEqual(auto.config.center,{'2027-01-02':35000,'2027-01-03':28000});
  assert.deepEqual(auto.held,[{date:'2027-01-02',stored:35000,seen:36000}]);
  assert.deepEqual(auto.warnings,[]);
  const only=await previewFile(Buffer.from('날짜,집행 광고비(원)\n2027-01-04,4000'),'center',settings,'2027-01-04',undefined,true);
  assert.equal(only.unchanged,true);
  const manual=await previewFile(csv,'center',settings,'2027-01-04');
  assert.match(manual.warnings.join(' '),/오늘 광고비/);

  const folder=folderFor(t),store=openStore(join(folder,'daily.sqlite3')),box=join(folder,'광고받기');
  mkdirSync(box);
  store.configure(0,settings);
  writeFileSync(join(box,'a.csv'),csv);
  const conflicts=openConflicts(folder);
  const worker=startInbox({folder:box,store,today:()=>'2027-01-04',conflicts});
  t.after(async()=>{await worker.close();store.close();});
  for(let i=0;i<80&&!worker.status().error;i++)await delay(100);
  assert.match(worker.status().error,/2027-01-02 기존 광고비/);
  assert.deepEqual(store.settings().center,{'2027-01-02':35000,'2027-01-03':28000});
  conflicts.choose(store,null,{kind:'center',date:'2027-01-02',choice:'keep'});
  await worker.retry();
  for(let i=0;i<80&&worker.status().error;i++)await delay(100);
  assert.equal(worker.status().error,null);
  assert.equal(store.settings().center['2027-01-02'],35000);
});

test('포함 택배비는 2,700원이 아니어도 적힌 만큼 되돌리고, 로켓그로스는 그대로 둔다',()=>{
  const day=channel=>({date,amount:40000,quantity:2,items:[{vendorItemId:'1',amount:40000,quantity:2,channel}]});
  const rate=parcel=>({rates:[{id:'1',from:date,unitMargin:4000,parcel}],center:{},report:{}});
  for(const parcel of [0,2700,3000])
    assert.equal(priceDays([day('seller')],rate(parcel))[0].margin,8000+2*parcel);
  assert.equal(priceDays([day('growth')],rate(3000))[0].margin,8000);
});
test('수량 0에 금액이 남은 줄은 0원 마진으로 확정하지 않는다',()=>{
  const line=(amount,quantity)=>({vendorItemId:'1',amount,quantity,channel:'seller'});
  const settings={rates:[{id:'1',from:date,unitMargin:4000,parcel:0}],center:{},report:{}};
  const margin=item=>priceDays([{date,amount:item.amount,quantity:item.quantity,items:[item]}],settings)[0].margin;
  assert.equal(margin(line(-5000,0)),null);
  assert.equal(margin(line(0,0)),0);
});

const history={version:1,sales:[],orders:[],rates:[],expenses:[],center:{},archiveAds:{},workbook:{}};
async function open(t,folder,options={}){
  const app=await startLedger({file:join(folder,'daily.sqlite3'),historyFile:join(folder,'history.json'),downloadsFolder:folder,
    now:()=>Date.parse('2027-01-02T12:00:00+09:00'),...options});
  let closed=false;
  const close=async()=>{if(!closed){closed=true;await app.close();}};
  t.after(close);
  const state=async()=>(await fetch(app.url+'/api/state')).json();
  const post=async(path,body)=>{
    const {token}=await state();
    const res=await fetch(app.url+'/api/'+path,{method:'POST',headers:{origin:app.url,'x-ledger-token':token,'content-type':'application/json'},body:JSON.stringify(body)});
    return {status:res.status,...await res.json()};
  };
  return {state,post,close,url:app.url};
}
test('읽은 적 있는 보관 파일이 사라지면 알리고, 처음부터 없던 경우는 조용하다',async t=>{
  const folder=folderFor(t);
  let app=await open(t,folder);
  assert.equal((await app.state()).historyError,false);
  await app.close();
  writeFileSync(join(folder,'history.json'),JSON.stringify(history));
  app=await open(t,folder);
  assert.equal((await app.state()).historyError,false);
  await app.close();
  rmSync(join(folder,'history.json'));
  app=await open(t,folder);
  assert.equal((await app.state()).historyError,'missing');
});
test('확정 광고비 파일이 깨져도 장부는 열리고 온라인 반영은 이유를 알린다',async t=>{
  const folder=folderFor(t);
  writeFileSync(join(folder,'history.json'),JSON.stringify(history));
  for(const bad of ['{깨짐','[]','{"2027-13":1}','{"2027-01":-1}']){
    writeFileSync(join(folder,'confirmed-ads.json'),bad);
    const app=await open(t,folder);
    const state=await app.state();
    assert.equal(state.confirmedError,true);
    assert.deepEqual(state.confirmedAds,{});
    await app.close();
  }
  const {wingDay}=await import('./wing.mjs');
  const store=openStore(join(folder,'daily.sqlite3'));
  store.save(wingDay(sheet(1000),date),null);store.close();
  assert.throws(()=>prepare(folder),/confirmed-ads\.json/);
});
test('백업 한 번에 두 장부와 보관 파일, 확정액, 대조 기록이 함께 담긴다',async t=>{
  const folder=folderFor(t);
  writeFileSync(join(folder,'history.json'),JSON.stringify(history));
  writeFileSync(join(folder,'confirmed-ads.json'),'{"2027-01":100}');
  const app=await open(t,folder);
  smartAction(folder,'save',smartDay('결제일,상품주문번호,상품번호,순수량,순매출\n'+date+',1,11,2,24000',date,false),null);
  openConflicts(folder).record('center',date,1,2);
  const result=await app.post('backup',{});
  const expected=['confirmed-ads.json','daily.sqlite3',conflictFile,'history.json','smartstore.sqlite3'].sort();
  assert.deepEqual(readdirSync(result.path).sort(),expected);
  assert.deepEqual([...result.files].sort(),expected);
  assert.equal(readdirSync(folder).some(name=>/backup|pending/.test(name)),false);
  const copy=openStore(join(result.path,'smartstore.sqlite3'),{demo:true});
  try{assert.equal(copy.list()[0].amount,24000);}finally{copy.close();}
});
test('대조 목록은 화면에 나오고 고른 금액이 장부에 저장된다',async t=>{
  const folder=folderFor(t);
  const {wingDay}=await import('./wing.mjs');
  const store=openStore(join(folder,'daily.sqlite3'));
  store.save(wingDay(sheet(10000),date),null);
  store.configure(0,{...store.settings(),center:{[date]:1000}});
  store.close();
  openConflicts(folder).record('center',date,1000,1500);
  const app=await open(t,folder);
  let state=await app.state();
  assert.deepEqual(state.review.map(r=>[r.label,r.stored,r.seen]),[['광고센터 광고비',1000,1500]]);
  assert.equal(state.ledger[0].conflict,true);
  assert.equal((await app.post('conflict',{kind:'center',date,choice:'x'})).status,400);
  state=await app.post('conflict',{kind:'center',date,choice:'new'});
  assert.deepEqual(state.review,[]);
  assert.equal(state.ledger[0].center,1500);
  assert.equal(state.ledger[0].conflict,undefined);
  assert.equal((await app.post('conflict',{kind:'center',date,choice:'new'})).status,400);
});
test('한 판매방식만 등록한 날은 저장한 뒤에도 표시한다',async t=>{
  const folder=folderFor(t);
  const store=openStore(join(folder,'daily.sqlite3'));
  const item=channel=>({vendorItemId:'1',channel,amount:1000,quantity:1,name:'가상'});
  store.save({date:'2026-12-31',amount:2000,quantity:2,items:[item('seller'),{...item('growth')}]},null);
  store.save({date,amount:1000,quantity:1,items:[item('seller')]},null);
  store.close();
  const {ledger}=await (await open(t,folder)).state();
  assert.deepEqual(ledger.map(d=>d.oneChannel),[undefined,'seller']);
});

function syncFixture(t,local){
  const folder=folderFor(t),base='https://example.supabase.co',env={folder,local,remote:null,posts:0};
  writeFileSync(join(folder,'.env'),'PC_LEDGER_SYNC=1\nSUPABASE_URL='+base+'\nSUPABASE_SECRET_KEY='+secret());
  const fetchImpl=async(url,options)=>{
    if(url.includes('/bucket/'))return Response.json({id:'pc-ledger-private',public:false});
    if(options.method==='POST'){env.posts++;env.remote=JSON.parse(options.body);return Response.json({});}
    return env.remote?Response.json(env.remote):Response.json({statusCode:'404',message:'Object not found'},{status:400});
  };
  env.start=()=>{
    const client=startOnlineSync({folder,envFile:join(folder,'.env'),fetchImpl,prepareImpl:()=>env.local});
    t.after(()=>client.close());
    return client;
  };
  return env;
}
const row=(day,extra={})=>({date:day,quantity:1,amount:10000,items:[],margin:5000,ad:null,...extra});
const snapshot=data=>({data:{rows:[row('2026-12-01')],rates:[],expenses:[],...data},confirmations:[]});
const smartRow=day=>({date:day,quantity:1,amount:10000});
test('장부에서 사라진 네이버 날짜는 웹에서 지우지 않고, 공유를 끈 날만 뺀다',async t=>{
  const days=['2027-01-01','2027-01-02','2027-01-03'];
  const env=syncFixture(t,snapshot({smart:days.map(smartRow)}));
  const save=(day,id)=>smartAction(env.folder,'save',smartDay('결제일,상품주문번호,상품번호,순수량,순매출\n'+day+','+id+',11,1,10000','2027-01-09',true),null);
  const client=env.start();
  assert.equal((await client.retry()).state,'synced');
  save(days[0],1);
  env.local=snapshot({smart:[smartRow(days[0])]});
  const status=await client.retry();
  assert.equal(status.state,'error');
  assert.match(status.message,/2027-01-02 외 1일/);
  assert.equal(env.remote.data.smart.length,3);
  save(days[1],2);save(days[2],3);
  assert.equal((await client.retry()).state,'synced');
  assert.equal(env.remote.data.smart.length,1);
});
test('올린 기록이 없는 PC는 확인하기 전까지 다른 웹 자료를 덮어쓰지 않는다',async t=>{
  const env=syncFixture(t,snapshot());
  env.remote={version:1,updatedAt:'2026-12-02T00:00:00.000Z',...snapshot({rows:[row('2026-12-01',{margin:8000})]})};
  const client=env.start();
  let status=await client.retry(true);
  assert.equal(status.state,'error');
  assert.match(status.message,/다른 항목 1건/);
  assert.equal((await client.overwrite('wrong')).state,'error');
  // 확인하는 사이 웹 자료가 또 바뀌면 다시 묻는다.
  env.remote={...env.remote,updatedAt:'2026-12-03T00:00:00.000Z'};
  const again=await client.overwrite(status.confirm);
  assert.equal(again.state,'error');
  assert.equal(env.posts,0);
  status=await client.overwrite(again.confirm);
  assert.equal(status.state,'synced');
  assert.equal(status.confirm,undefined);
  assert.equal(env.remote.data.rows[0].margin,5000);
});
test('한도에 가까우면 미리 알리고, 넘으면 오래된 날만 하루 합계로 줄여 계속 올린다',async t=>{
  const items=n=>Array.from({length:n},(_,i)=>({name:'가상 상품 이름 '.repeat(5),id:String(i),channel:'seller',quantity:1,amount:500,margin:250,unitMargin:250}));
  const many=(count,size)=>Array.from({length:count},(_,i)=>{
    const day=new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
    return row(day,{items:items(size),margin:i===1?null:5000});
  });
  const near=snapshot({rows:many(365,37)});
  const env=syncFixture(t,near);
  const client=env.start();
  let status=await client.retry();
  assert.equal(status.state,'synced');
  assert.match(status.message,/한도의 \d+%/);
  env.local=snapshot({rows:many(500,37)});
  const sums=env.local.data.rows.map(r=>[r.date,r.amount,r.margin]);
  status=await client.retry();
  assert.equal(status.state,'synced');
  assert.match(status.message,/하루 합계만/);
  assert.ok(Buffer.byteLength(JSON.stringify(env.remote))<=maxBytes);
  assert.deepEqual(env.remote.data.rows.map(r=>[r.date,r.amount,r.margin]),sums);
  assert.equal(env.remote.data.rows[0].trimmed,true);
  assert.ok(env.remote.data.rows[1].items.length);
  assert.ok(env.remote.data.rows.slice(-365).every(r=>r.items.length));
  assert.equal(env.local.data.rows[0].items.length,37);
  // 옵션 줄을 뺀 날도 택배비 누락 경고는 그대로다.
  const [first]=fitSnapshot(env.local).local.data.rows;
  assert.equal(monthTotals('2026-01',[first],[],'2026-01-02').missingParcel,true);
  await client.retry();
  assert.equal(env.posts,2);
});

// ---- 2026-12-23 추가: 새벽 자료, 7일치 광고비, 자동 백업과 복원
function weekFixture(t){
  const env=yesterdayFixture(t);
  env.ads={};env.wing=100000;
  const shift=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
  const browser={connected:async()=>true,finish:async()=>{},close:async()=>{},get:async(kind,day)=>{
    if(kind==='wing')return {bytes:Buffer.from('x')};
    const days=Array.from({length:7},(_,i)=>shift(day,i-6));
    return {start:days[0],yesterday:env.ads[day]??0,total:days.reduce((s,d)=>s+(env.ads[d]??0),0),
      bytes:Buffer.from('날짜,집행 광고비(원)\n'+days.map(d=>d+','+(env.ads[d]??0)).join('\n'))};
  }};
  env.at=async when=>{
    env.stamp=Date.parse(when);
    const day=shift(new Date(env.stamp+32400000).toISOString().slice(0,10),-1);
    const job=startYesterday({folder:env.folder,store:env.store,browser,api:async()=>0,now:()=>env.stamp,
      decode:async()=>sheet(env.wing).map((r,i)=>i?r.with(0,day):r)});
    const status=await job.run();
    await job.close();
    return status;
  };
  env.open=()=>unresolved(env.folder,env.store,null);
  return env;
}
test('새벽에 받고 이틀 뒤에 켜도 광고비는 고쳐지고 판매는 잠정으로 남는다',async t=>{
  const env=weekFixture(t);
  env.ads={[date]:3000};env.wing=90000;
  await env.at('2027-01-02T01:00:00+09:00');
  assert.equal(env.open().filter(r=>r.early).length,2);
  env.ads={[date]:10000,'2027-01-02':20000,'2027-01-03':30000};env.wing=100000;
  await env.at('2027-01-04T10:00:00+09:00');
  const {center}=env.store.settings();
  assert.deepEqual([center[date],center['2027-01-02'],center['2027-01-03']],[10000,20000,30000]);
  assert.deepEqual(env.open(),[{kind:'wing',label:'WING 판매',date,stored:90000,seen:null,early:true}]);
  const rows=[{date,amount:90000,margin:1000,ad:10000,early:true}];
  assert.ok(monthTotals('2027-01',rows,cost,'2027-01-02').warnings.includes('새벽 자료 확인 필요 1일'));
  const full=Array.from({length:31},(_,i)=>({date:'2027-01-'+String(i+1).padStart(2,'0'),amount:1,margin:1,ad:0,...(!i&&{early:true})}));
  assert.equal(monthTotals('2027-01',full,cost,'2027-02-01').final,null);
  assert.equal(monthTotals('2027-01',full.map(({early,...d})=>d),cost,'2027-02-01').final,31);
  const conflicts=openConflicts(env.folder);
  assert.throws(()=>conflicts.choose(env.store,null,{kind:'wing',date,choice:'new'}),/다시 확인/);
  conflicts.choose(env.store,null,{kind:'wing',date,choice:'keep'});
  assert.deepEqual(env.open(),[]);
  assert.equal(env.store.get(date).amount,90000);
});
test('7일치 파일은 다른 금액과 상품광고·보관 광고비를 덮어쓰지 않는다',async t=>{
  const env=weekFixture(t);
  env.store.configure(0,{...env.store.settings(),center:{'2027-01-02':5},report:{'2027-01-03':7}});
  env.ads={'2027-01-02':20000,'2027-01-03':30000,'2027-01-04':40000,'2027-01-05':50000};
  const status=await env.at('2027-01-06T10:00:00+09:00');
  assert.match(status.ads,/확인 완료/);
  const {center}=env.store.settings();
  assert.equal(center['2027-01-02'],5);
  assert.equal(center['2027-01-03'],undefined);
  assert.equal(center['2027-01-04'],40000);
  assert.deepEqual(env.open().map(r=>[r.date,r.stored,r.seen]),[['2027-01-02',5,20000]]);
});
test('새벽에 광고 폴더로 들어온 어제 금액도 잠정이고, 다음 파일로 바뀐다',async t=>{
  const folder=folderFor(t),store=openStore(join(folder,'daily.sqlite3')),box=join(folder,'광고받기');
  mkdirSync(box);
  const conflicts=openConflicts(folder);
  let day='2027-01-02',stamp=Date.parse('2027-01-02T02:00:00+09:00');
  const worker=startInbox({folder:box,store,today:()=>day,conflicts,now:()=>stamp});
  t.after(async()=>{await worker.close();store.close();});
  const until=async ok=>{for(let i=0;i<80&&!ok();i++)await delay(100);assert.ok(ok());};
  writeFileSync(join(box,'a.csv'),'날짜,집행 광고비(원)\n2026-12-31,500\n'+date+',3000');
  await until(()=>store.settings().center[date]===3000);
  assert.deepEqual(unresolved(folder,store,null).map(r=>[r.date,r.early]),[[date,true]]);
  day='2027-01-04';stamp=Date.parse('2027-01-04T10:00:00+09:00');
  writeFileSync(join(box,'b.csv'),'날짜,집행 광고비(원)\n'+date+',10000\n2027-01-02,20000');
  await until(()=>store.settings().center[date]===10000);
  await until(()=>!unresolved(folder,store,null).length);
  assert.equal(worker.status().error,null);
});

test('자동 백업은 하루 한 번이고 최근 14일과 매달 첫 백업만 남긴다',t=>{
  const folder=folderFor(t),file=join(folder,'daily.sqlite3'),store=openStore(file),root=join(folder,'백업');
  t.after(()=>store.close());
  const save=n=>store.save({date:n,amount:1,quantity:1,items:[]},null);
  save(date);
  const run=(today,keep)=>autoBackup({folder,file,store,today,keep});
  const names=()=>readdirSync(root).sort();
  mkdirSync(join(root,'내 폴더'),{recursive:true});
  for(let i=0;i<40;i++)run(new Date(Date.UTC(2027,0,20+i)).toISOString().slice(0,10));
  assert.equal(run('2027-02-28'),null);
  const autos=names().filter(n=>n.startsWith('auto-'));
  assert.deepEqual([autos.length,autos[0],autos[1],autos.at(-1)],[16,'auto-2027-01-20','auto-2027-02-01','auto-2027-02-28']);
  assert.ok(names().includes('내 폴더'));
  // 못 읽은 파일이 있거나 판매일이 줄었으면 옛 백업을 지우지 않는다.
  run('2027-03-01',false);
  assert.equal(names().filter(n=>n.startsWith('auto-')).length,17);
});
test('판매일이 줄어든 장부는 옛 자동 백업을 지우지 않는다',t=>{
  const folder=folderFor(t),file=join(folder,'daily.sqlite3');
  let store=openStore(file);
  for(const d of [date,'2027-01-02'])store.save({date:d,amount:1,quantity:1,items:[]},null);
  for(let i=1;i<=16;i++)autoBackup({folder,file,store,today:'2027-03-'+String(i).padStart(2,'0')});
  const before=readdirSync(join(folder,'백업')).length;
  store.close();rmSync(file);
  store=openStore(file);
  t.after(()=>store.close());
  autoBackup({folder,file,store,today:'2027-03-17'});
  assert.equal(readdirSync(join(folder,'백업')).length,before+1);
});
test('백업에서 되돌리면 다시 열 때 모두 바뀌고, 직전 장부도 남아 다시 돌아갈 수 있다',async t=>{
  const folder=folderFor(t),file=join(folder,'daily.sqlite3');
  const sale=(n,amount)=>{const s=openStore(file);try{s.save({date:n,amount,quantity:1,items:[]},s.get(n));}finally{s.close();}};
  writeFileSync(join(folder,'history.json'),JSON.stringify(history));
  sale(date,1000);
  let app=await open(t,folder);
  smartAction(folder,'save',smartDay('결제일,상품주문번호,상품번호,순수량,순매출\n'+date+',1,11,2,24000',date,false),null);
  const first=(await app.post('backup',{})).path.split(/[\\/]/).at(-1);
  await app.close();
  sale(date,9999);sale('2027-01-02',5000);
  writeFileSync(join(folder,'confirmed-ads.json'),'{"2027-01":100}');
  app=await open(t,folder);
  const list=async()=>{
    const {url}=app;
    return (await fetch(url+'/api/backups')).json();
  };
  let info=await list();
  assert.deepEqual(info.current.cp,{days:2,amount:14999,last:'2027-01-02'});
  assert.deepEqual(info.backups.map(b=>[b.name,b.kind,b.cp.days,b.cp.amount,b.naver.amount]),[[first,'직접',1,1000,24000]]);
  for(const name of ['../..','없음',first+'/..',7])assert.equal((await app.post('restore',{name})).status,400);
  await app.post('restore',{name:first});
  await app.post('restore',{name:null});
  assert.equal((await list()).pending,null);
  await app.post('restore',{name:first});
  assert.equal((await app.state()).ledger.length,2);
  await app.close();
  app=await open(t,folder);
  let state=await app.state();
  assert.deepEqual(state.ledger.map(d=>d.amount),[1000]);
  assert.equal(state.restored.ok,true);
  assert.equal(smartView(folder).days[0].amount,24000);
  // 백업에 없던 파일은 지우지 않는다.
  assert.deepEqual(state.confirmedAds,{'2027-01':100});
  assert.equal(readdirSync(folder).some(n=>/pending/.test(n)),false);
  await app.post('restore',{name:state.restored.safety});
  await app.close();
  app=await open(t,folder);
  assert.deepEqual((await app.state()).ledger.map(d=>d.amount),[9999,5000]);
  await app.close();
  app=await open(t,folder);
  assert.equal((await app.state()).restored,null);
});
test('깨진 백업은 고를 수 없고, 고른 뒤 깨져도 지금 장부를 그대로 연다',async t=>{
  const folder=folderFor(t),file=join(folder,'daily.sqlite3');
  const s=openStore(file);s.save({date,amount:1000,quantity:1,items:[]},null);s.close();
  let app=await open(t,folder);
  const {path}=await app.post('backup',{}),name=path.split(/[\\/]/).at(-1);
  await app.post('restore',{name});
  writeFileSync(join(path,'daily.sqlite3'),'깨짐');
  assert.equal((await app.post('restore',{name})).status,400);
  await app.close();
  app=await open(t,folder);
  const state=await app.state();
  assert.deepEqual([state.restored.ok,state.ledger[0].amount],[false,1000]);
  assert.equal(existsSync(join(folder,'restore-pending.json')),false);
});
test('지금 장부가 깨져 열리지 않아도 백업으로 되돌릴 수 있다',async t=>{
  const folder=folderFor(t),file=join(folder,'daily.sqlite3');
  const s=openStore(file);s.save({date,amount:1000,quantity:1,items:[]},null);s.close();
  let app=await open(t,folder);
  const name=(await app.post('backup',{})).path.split(/[\\/]/).at(-1);
  await app.close();
  writeFileSync(file,'깨진 장부');
  await assert.rejects(open(t,folder));
  writeFileSync(join(folder,'restore-pending.json'),JSON.stringify({name}));
  app=await open(t,folder);
  const state=await app.state();
  assert.equal(state.ledger[0].amount,1000);
  assert.equal(readFileSync(join(folder,'백업',state.restored.safety,'daily.sqlite3'),'utf8'),'깨진 장부');
});

// ---- 빠진 판매일과 주문 기준 잠정 금액
const line=(channel,amount,quantity=1,id='1')=>({vendorItemId:id,name:'가상 상품',channel,amount,quantity});
function officeFixture(days,{mode='live',savedAt='2027-01-05T08:10:00+09:00'}={}){
  const base=folderFor(),folder=join(base,'CoupangLedgerPC');
  mkdirSync(folder);mkdirSync(join(base,'CoupangLedger'));
  const orders=value=>writeFileSync(ordersPath(folder),typeof value==='string'?value:JSON.stringify({version:1,mode,savedAt,days:value}));
  if(days)orders(days);
  writeFileSync(join(folder,'history.json'),JSON.stringify(history));
  const store=openStore(join(folder,'daily.sqlite3'));
  const item={vendorItemId:'1',channel:'seller',amount:50000,quantity:1,name:'가상 상품'};
  for(const d of ['2027-01-01','2027-01-03'])store.save({date:d,amount:50000,quantity:1,items:[item]},null);
  store.configure(0,{...store.settings(),center:{'2027-01-01':0,'2027-01-02':0,'2027-01-03':0},
    rates:[{id:'1',from:'2026-01-01',name:'가상 상품',grade:'',unitMargin:4000,parcel:0}]});
  store.close();
  return {folder,orders,now:()=>Date.parse('2027-01-05T09:00:00+09:00')};
}
const apiDays=[{date:'2027-01-02',seller:true,growth:true,items:[line('seller',30000,2),line('growth',20000,1,'2')]},
  {date:'2027-01-03',seller:true,growth:true,items:[line('seller',77777)]},
  {date:'2027-01-04',seller:true,growth:false,items:[]},
  {date:'2027-01-05',seller:false,growth:false,items:[line('seller',9000)]}];
test('빠진 판매일만 찾고, 주문 금액은 잠정으로만 붙이며 합계에는 넣지 않는다',async t=>{
  const env=officeFixture(apiDays);
  const app=await open(t,env.folder,{now:env.now});
  const state=await app.state();
  assert.deepEqual(state.gaps,[
    {date:'2027-01-02',reason:'missing',order:{amount:50000,quantity:3,partial:false,growth:true}},
    {date:'2027-01-04',reason:'missing',order:{amount:0,quantity:0,partial:true,growth:false}}]);
  const day=state.ledger.find(d=>d.date==='2027-01-02');
  assert.deepEqual([day.amount,day.margin,day.items.length,day.order.items.length],[null,null,0,2]);
  // 등록된 날의 금액은 주문 금액으로 바뀌지 않는다.
  assert.equal(state.ledger.find(d=>d.date==='2027-01-03').amount,50000);
  const month=list=>monthTotals('2027-01',list.map(d=>({...d,ad:d.center})),[],'2027-01-05');
  const plain=month(state.ledger),without=month(state.ledger.filter(d=>d.amount!==null));
  assert.equal(plain.estimate,8000);
  assert.equal(plain.estimate,without.estimate);
  assert.equal(plain.final,null);
  assert.ok(plain.warnings[0].startsWith('판매 자료 2일, 4일 누락'));
  // WING 자료를 등록하면 목록에서 빠진다.
  const {wingDay}=await import('./wing.mjs');
  const other=openStore(join(env.folder,'daily.sqlite3'));
  const {date:unused,...rest}=wingDay(sheet(45000),date);
  other.save({...rest,date:'2027-01-02'},null);other.close();
  assert.deepEqual((await app.state()).gaps.map(g=>g.date),['2027-01-04']);
});
test('휴대폰에는 빠진 날의 합계만 잠정으로 보내고 상품명은 보내지 않는다',async t=>{
  const env=officeFixture(apiDays);
  const local=prepare(env.folder,env.now());
  assert.deepEqual(local.data.tentative,[
    {date:'2027-01-02',amount:50000,quantity:3,partial:false},
    {date:'2027-01-04',amount:0,quantity:0,partial:true},
    {date:'2027-01-05',amount:9000,quantity:1,partial:true}]);
  assert.deepEqual(local.data.rows.map(r=>r.date),['2027-01-01','2027-01-03']);
  const sync=syncFixture(t,local);
  assert.equal((await sync.start().retry()).state,'synced');
  sync.local={...local,data:{...local.data,tentative:[{date:'2027-01-01',amount:1,quantity:1,partial:true}]}};
  assert.equal((await sync.start().retry(true)).state,'error');
});
test('주문 파일이 없거나 깨졌거나 연습 자료여도 장부는 열리고 이유를 구분한다',async t=>{
  const env=officeFixture(null);
  const app=await open(t,env.folder,{now:env.now});
  let state=await app.state();
  assert.deepEqual([state.orders.error,state.orders.savedAt,state.gaps.map(g=>g.order)],[false,null,[null,null]]);
  for(const bad of ['{깨짐',JSON.stringify({version:1,mode:'mock',savedAt:'2027-01-05T08:10:00+09:00',days:[]}),
    JSON.stringify({version:1,mode:'live',savedAt:'2027-01-05T08:10:00+09:00',days:[{...apiDays[0],items:[{...line('seller',1),channel:'x'}]}]})]){
    env.orders(bad);
    state=await app.state();
    assert.equal(state.orders.error,true);
    assert.equal(state.gaps.length,2);
    assert.equal(prepare(env.folder,env.now()).data.tentative,undefined);
  }
  env.orders(apiDays);
  assert.equal((await app.state()).orders.error,false);
});
test('최근 31일과 장부 시작일 안에서만 찾고, 어제는 오전 8시부터, 새벽 자료도 함께 찾는다',()=>{
  const row=(d,amount=1)=>({date:d,amount,items:[]});
  const at=value=>Date.parse(value);
  assert.deepEqual(salesGaps([],[],at('2027-01-05T09:00:00+09:00')),[]);
  const ledger=[row('2027-01-02'),row('2027-01-03')];
  assert.deepEqual(salesGaps(ledger,[],at('2027-01-05T07:59:00+09:00')),[]);
  assert.deepEqual(salesGaps(ledger,[],at('2027-01-05T08:00:00+09:00')).map(g=>g.date),['2027-01-04']);
  assert.equal(salesGaps([row('2026-06-01')],[],at('2027-01-05T09:00:00+09:00')).length,31);
  const early=[{kind:'wing',date:'2027-01-03',early:true},{kind:'center',date:'2027-01-02',early:true}];
  assert.deepEqual(salesGaps(ledger,early,at('2027-01-05T07:00:00+09:00')).map(g=>[g.date,g.reason]),[['2027-01-03','early']]);
});
test('전환 전 확인 도구는 원본과 설정을 건드리지 않고 복사본의 월 합계만 보여 준다',async()=>{
  const {checkCopy,copyLedger}=await import('./check-copy.mjs');
  const env=officeFixture(apiDays);
  writeFileSync(join(env.folder,'.naver.env'),'잠긴 값');
  writeFileSync(join(env.folder,'report-pages.json'),'{}');
  const before=readdirSync(env.folder).sort().map(n=>[n,readFileSync(join(env.folder,n)).toString('hex')]);
  const copy=copyLedger(env.folder);
  assert.deepEqual(readdirSync(copy.folder).sort(),['daily.sqlite3','history.json']);
  rmSync(copy.base,{recursive:true,force:true});
  const {months}=await checkCopy(env.folder);
  assert.deepEqual([months[0]['월'],months[0]['판매일'],months[0]['순매출'],months[0]['판매 마진'],months[0]['광고비']],['2027-01',2,100000,8000,0]);
  assert.equal(JSON.stringify(months).includes('가상 상품'),false);
  assert.deepEqual(readdirSync(env.folder).sort().map(n=>[n,readFileSync(join(env.folder,n)).toString('hex')]),before);
  writeFileSync(join(env.folder,'daily.sqlite3-journal'),'x');
  await assert.rejects(checkCopy(env.folder),/닫고 다시/);
});
