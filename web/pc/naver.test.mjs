import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {smartAction,smartCosts,smartDays,smartUnits,smartView} from './smartstore.mjs';
import {naverClient,collectDay,nameDates} from './naver.mjs';
import {channelReport} from '../public/pc-ledger/channels.mjs';
import {genSalt,compare} from 'bcryptjs';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {startNaver} from './naver.mjs';

const date='2027-01-01';
const folderFor=t=>{
 const dir=mkdtempSync(join(tmpdir(),'naver-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return dir;
};
function order(id='123',overrides={}){
 return {productOrderId:id,content:{order:{paymentDate:date+'T14:00:00+09:00',unwanted:'not-for-ledger'},
  productOrder:{productOrderId:id,merchantChannelId:'111',productId:'456',itemNo:'22',productOrderStatus:'PAYED',
   initialQuantity:2,remainQuantity:2,remainPaymentAmount:20000,paymentCommission:600,channelCommission:400,
   expectedSettlementAmount:19000,...overrides}}};
}
test('결제일 중복 수집, 적용일별 원가와 두 채널 합산 검산',async t=>{
 const folder=folderFor(t),read=async()=>[order()];
 assert.equal(await collectDay(folder,read,date,true),true);
 assert.equal(await collectDay(folder,read,date,true),false);
 const first=smartView(folder);
 assert.equal(first.days[0].goods,null);
 assert.equal(first.days[0].fee,1000);
 smartCosts(folder,{date,revision:0,units:{'456/22':4000},shipping:2700,ad:300,extra:0,share:true});
 const shared=smartView(folder,true);
 assert.equal(shared.days[0].goods,8000);
 assert.doesNotMatch(JSON.stringify(shared),/123|456|not-for-ledger/);
 const report=channelReport({month:'2027-01',today:'2027-01-02',cp:[{date,amount:40000,margin:20000,ad:1000}],
   smart:shared.days,expenses:[{month:'2027-01',category:'택배비',amount:3500}]});
 assert.deepEqual(report.days[0].all,{amount:60000,cost:33000,margin:27000});
 assert.equal(report.month.all.margin,23500);
 assert.equal(report.month.all.cost,36500);
 await collectDay(folder,async()=>[order('123',{remainQuantity:1,remainPaymentAmount:10000})],date,false);
 const changed=smartView(folder).days[0];
 assert.equal(changed.goods,4000);
 assert.equal(changed.amount,10000);
 assert.equal(changed.fee,null);
 assert.equal(changed.ad,300);
 await assert.rejects(collectDay(folder,async()=>[],date,true));
 assert.equal(smartView(folder).days[0].amount,10000);
});

const page=(contents,page=1,hasNext=false)=>Response.json({data:{contents,pagination:{page,hasNext}}});
test('SELF 서명과 토큰 갱신, 한국 결제일, 수량 클레임과 페이지 조회',async()=>{
 const id=randomUUID(),secret=await genSalt(4),now=()=>Date.parse(date);
 let logins=0,reads=0;
 const request=async(url,options)=>{
   const u=new URL(url);
   assert.equal(u.origin,'https://api.commerce.naver.com');
   assert.equal(options.redirect,'error');
   if(u.pathname.endsWith('/oauth2/token')){
     logins++;
     assert.equal(options.method,'POST');
     assert.equal(options.body.get('type'),'SELF');
     assert.equal(options.body.get('grant_type'),'client_credentials');
     assert.ok(await compare(id+'_'+now(),Buffer.from(options.body.get('client_secret_sign'),'base64').toString()));
     return Response.json({access_token:randomUUID(),expires_in:10800});
   }
   assert.equal(u.pathname,'/external/v1/pay-order/seller/product-orders');
   assert.equal(u.searchParams.get('from'),date+'T00:00:00.000+09:00');
   assert.equal(u.searchParams.get('to'),date+'T23:59:59.999+09:00');
   assert.equal(u.searchParams.get('quantityClaimCompatibility'),'true');
   assert.equal(u.searchParams.get('rangeType'),'PAYED_DATETIME');
   assert.ok(options.headers.Authorization.startsWith('Bearer '));
   if(++reads===1)return new Response(null,{status:401});
   return u.searchParams.get('page')==='1'?page([order()],1,true):page([order('991')],2);
 };
 const load=naverClient({id,secret},{request,now,pause:async()=>{}});
 assert.equal((await load(date)).length,2);
 assert.equal((await load(date)).length,2);
 assert.equal(logins,2);
 assert.equal(reads,5);
});
test('조회 실패·중복·다른 스토어·날짜 변경은 기존 결제일을 보존하고 개인정보를 저장하지 않는다',async t=>{
 const folder=folderFor(t);
 await collectDay(folder,async()=>[order()],date,true);
 const fake=async result=>collectDay(folder,async()=>result,date,true);
 for(const bad of [[order(),order()],[order('123',{merchantChannelId:'222'})],[order('123',{remainPaymentAmount:null})],
   [order('123',{productOrderStatus:'RETURNED'})],[order('123',{remainQuantity:0})]]){
   await assert.rejects(fake(bad));
 }
 await assert.rejects(collectDay(folder,async()=>[order()],'2027-01-02',true));
 assert.equal(smartView(folder).days[0].amount,20000);
 assert.equal(readFileSync(join(folder,'smartstore.sqlite3')).includes('not-for-ledger'),false);
 await fake([order('123',{productOrderStatus:'RETURNED',remainQuantity:0,remainPaymentAmount:0,paymentCommission:0,channelCommission:0})]);
 const d=smartView(folder).days[0];
 assert.equal(d.amount,0);
 assert.equal(d.goods,0);
 assert.equal(d.review,true);
 assert.equal(d.fee,0);
 assert.throws(()=>smartAction(folder,'preview',{date,items:[]}),/수기/);
});
test('두 번째 페이지 오류와 호출 제한은 0원으로 바꾸지 않는다',async t=>{
 const folder=folderFor(t),id=randomUUID(),secret=await genSalt(4);
 await collectDay(folder,async()=>[order()],date,false);
 for(const status of [429,500,200]){
   const load=naverClient({id,secret},{pause:async()=>{},request:async url=>{
     if(url.endsWith('token'))return Response.json({access_token:randomUUID(),expires_in:3600});
     if(new URL(url).searchParams.get('page')==='1')return page([order('222')],1,true);
     return Response.json({error:'not-for-ledger'},{status});
   }});
   await assert.rejects(collectDay(folder,load,date,true),status===429?/호출 한도/:/확인/);
 }
 assert.equal(smartView(folder,true).days.length,0);
 assert.equal(smartView(folder).days[0].amount,20000);
});
test('자동 실행은 어제 우선, 중복 요청 억제, 기간 재시도와 연결 해제',async t=>{
 const folder=folderFor(t),dates=[];
 let saved,updates=0;
 const vault={save:async v=>{saved=v;},exists:()=>!!saved,read:async()=>saved,clear:async()=>{saved=null;}};
 const runner=startNaver({folder,vault,now:()=>Date.parse('2027-01-02T12:00:00+09:00'),
   changed:()=>updates++,pause:async()=>{},client:()=>async d=>{dates.push(d);return d===date?[order()]:[];}});
 await runner.run({action:'auto'});
 assert.equal(dates.length,0);
 const id=randomUUID();
 const work=runner.run({action:'connect',id,secret:randomUUID(),share:true});
 assert.throws(()=>runner.run({action:'recent'}),/진행 중/);
 await work;
 assert.equal(dates[0],date);
 assert.equal(updates,1);
 assert.ok(runner.status().connected);
 assert.ok(!JSON.stringify(runner.status()).includes(id));
 await runner.run({action:'auto'});
 assert.equal(dates.length,8);
 await runner.run({action:'range',from:date,to:date});
 assert.equal(updates,2);
 assert.equal(dates.length,9);
 await assert.rejects(runner.run({action:'range',from:'2025-12-31',to:date}),/366일/);
 await runner.run({action:'disconnect'});
 assert.equal(runner.status().connected,false);
 assert.equal(smartView(folder,true).days.length,8);
});
test('원가 적용일, 일별 대체값, 미공유, 월 확정 광고비와 비용을 각각 한 번만 반영',async t=>{
 const folder=folderFor(t);
 for(const [i,d] of ['2026-12-31',date].entries()){
   const o=order(String(i+1));
   o.content.order.paymentDate=d+'T09:00:00+09:00';
   await collectDay(folder,async()=>[o],d,false);
   smartCosts(folder,{revision:i,date:d,units:{'456/22':i?5000:3000},ad:0,shipping:0,share:false});
 }
 assert.equal(smartView(folder,true).days.length,0);
 assert.deepEqual(smartView(folder).days.map(d=>d.goods),[6000,10000]);
 assert.throws(()=>smartCosts(folder,{revision:0,date,units:{},share:true}),/다른 창/);
 smartCosts(folder,{revision:2,date,units:{},goods:9200,fee:500,ad:0,shipping:0,extra:300,share:true});
 const cp=Array.from({length:31},(_,i)=>({date:'2027-01-'+String(i+1).padStart(2,'0'),amount:1000,margin:400,ad:100}));
 const report=channelReport({month:'2027-01',today:'2027-02-01',cp,smart:smartView(folder,true).days,
   expenses:[{month:'2027-01',category:'택배비',amount:500}],confirmed:2000});
 assert.deepEqual(report.month.naver,{amount:20000,cost:10000,margin:10000});
 assert.equal(report.month.cp.margin,9900);
 assert.equal(report.month.all.margin,19900);
 assert.equal(report.days[0].all.margin,10300);
 assert.equal(report.days[1].all.margin,null);
 assert.match(report.issues.naver.join(' '),/판매 자료/);
});
test('공유 일자의 누락 비용은 0원과 다르며 미확인 주문은 월 이익에 넣지 않는다',()=>{
 const smart=[{date,amount:20000,quantity:2,goods:8000,fee:1000,shipping:0,ad:null,extra:0},
  {date:'2027-01-02',amount:90000,quantity:1,goods:null,fee:2000,ad:500,shipping:0,extra:0,stale:true}];
 const result=channelReport({month:'2027-01',today:'2027-01-03',smart,cp:[]});
 assert.equal(result.days[0].naver.margin,null);
 assert.equal(result.month.naver.amount,110000);
 assert.equal(result.month.naver.margin,10500);
 assert.equal(result.month.all.margin,null);
 assert.match(result.issues.naver.join(' '),/광고비 1일 누락/);
 assert.match(result.issues.naver.join(' '),/매입원가 2일 누락/);
 assert.match(result.issues.naver.join(' '),/이전 자료/);
 smart[0].ad=0;
 assert.equal(channelReport({month:'2027-01',today:'2027-01-03',smart,cp:[]}).days[0].naver.margin,11000);
});
test('오프라인 후 지정일만 재조회해도 다른 실패일은 남고 수기 날은 덮어쓰지 않는다',async t=>{
 const folder=folderFor(t);
 const manual={date,source:'smartstore',items:[{product:'456',line:'123',quantity:1,amount:8000}],amount:8000,quantity:1,share:false};
 smartAction(folder,'save',manual,null);
 let offline=true;
 const runner=startNaver({folder,changed:()=>{},now:()=>Date.parse('2027-01-02'),
   vault:{exists:()=>true,read:async()=>({share:false})},pause:async()=>{},client:()=>async d=>{
     if(offline)throw Error('not-for-ledger');
     return d===date?[order()]:[];
   }});
 await runner.run({action:'recent'});
 assert.deepEqual(runner.status().outstanding,[date,'2027-01-02']);
 assert.ok(!JSON.stringify(runner.status()).includes('not-for-ledger'));
 offline=false;
 await runner.run({action:'range',from:'2027-01-02',to:'2027-01-02'});
 assert.deepEqual(runner.status().outstanding,[date]);
 await runner.run({action:'recent'});
 assert.equal(smartView(folder).days[0].amount,8000);
 assert.equal(smartView(folder).days[1].amount,0);
 assert.match(runner.status().message,/수기/);
});

const limitedMessage='네이버 호출 한도에 도달했습니다. 잠시 후 다시 시도하세요.';
const shiftDay=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
const rangeRunner=(t,read)=>{
 const folder=folderFor(t);
 return {folder,runner:startNaver({folder,changed:()=>{},now:()=>Date.parse('2027-01-02T12:00:00+09:00'),
   vault:{exists:()=>true,read:async()=>({share:false})},pause:async()=>{},client:()=>read})};
};

test('기간 가져오기는 366일까지 받고 367일은 거절한다. 쿠팡 기간 제한과는 따로다',async t=>{
 const asked=[];
 const {runner,folder}=rangeRunner(t,async d=>{asked.push(d);return [];});
 const to='2027-01-02',from=shiftDay(to,-365);
 await runner.run({action:'range',from,to});
 assert.equal(asked.length,366);
 assert.equal(asked[0],to);
 assert.equal(asked.at(-1),from);
 assert.equal(smartView(folder).days.length,366);
 assert.equal(runner.status().progress,undefined);
 assert.equal(runner.status().resume,undefined);
 await assert.rejects(runner.run({action:'range',from:shiftDay(from,-1),to}),/1~366일/);
 assert.equal(asked.length,366);
});

test('호출 한도로 멈추면 남은 날짜를 알려 주고, 같은 기간을 다시 누르면 남은 날짜만 이어서 받는다',async t=>{
 const asked=[];
 let blocked=true;
 const {runner}=rangeRunner(t,async d=>{
   asked.push(d);
   if(blocked&&d==='2026-12-29')throw new Error(limitedMessage);
   return [];
 });
 const progress=[];
 const work=runner.run({action:'range',from:'2026-12-20',to:'2027-01-02'});
 progress.push(runner.status().progress);
 await work;
 const stopped=runner.status();
 assert.deepEqual(asked,['2027-01-02','2027-01-01','2026-12-31','2026-12-30','2026-12-29']);
 assert.match(stopped.message,/호출 한도/);
 assert.match(stopped.message,/남은 날짜 10일\(2026-12-20~2026-12-29\)/);
 assert.equal(stopped.resume.dates.length,10);
 // 아직 묻지 않은 날짜는 실패 목록(자동 재조회 대상)에 넣지 않는다.
 assert.deepEqual(stopped.outstanding??[],[]);
 assert.equal(stopped.progress,undefined);
 assert.deepEqual(progress[0],{done:0,total:14});
 blocked=false;asked.length=0;
 await runner.run({action:'range',from:'2026-12-20',to:'2027-01-02'});
 assert.equal(asked[0],'2026-12-29');
 assert.equal(asked.length,10);
 assert.equal(runner.status().resume,undefined);
 assert.match(runner.status().message,/조회 완료/);
 // 다 받은 뒤 같은 기간을 다시 누르면 처음부터 다시 본다.
 asked.length=0;
 await runner.run({action:'range',from:'2026-12-20',to:'2027-01-02'});
 assert.equal(asked.length,14);
});

test('네이버가 429를 주면 잠깐 쉬고 다시 묻고, 계속 막히면 호출 한도로 멈춘다',async t=>{
 const folder=folderFor(t),id=randomUUID(),secret=await genSalt(4);
 const run=async(blocks,retryAfter)=>{
   let left=blocks,calls=0;
   const waits=[];
   const load=naverClient({id,secret},{pause:async ms=>{waits.push(ms);},request:async url=>{
     if(url.endsWith('token'))return Response.json({access_token:randomUUID(),expires_in:3600});
     calls++;
     if(left-->0)return new Response('{}',{status:429,headers:retryAfter?{'retry-after':String(retryAfter)}:{}});
     return page([order()],1,false);
   }});
   return {result:collectDay(folder,load,date,false),waits,calls:()=>calls};
 };
 const ok=await run(2);
 assert.equal(await ok.result,true);
 assert.deepEqual(ok.waits,[5000,15000]);
 const header=await run(1,2);
 await header.result;
 assert.deepEqual(header.waits,[2000]);
 const stuck=await run(99);
 await assert.rejects(stuck.result,/호출 한도/);
 assert.equal(stuck.calls(),4);
 assert.equal(smartView(folder).days[0].amount,20000);
});

test('상품 원가 한 번에 저장, 적용일별 원가, 택배비 기본값과 직접 입력 우선',async t=>{
 const folder=folderFor(t),next='2027-01-02';
 const on=(d,id,v)=>{const o=order(id,{productName:' 시험\n상품 ',productOption:'색상: 블랙',...v});o.content.order.paymentDate=d+'T10:00:00+09:00';return o;};
 await collectDay(folder,async()=>[on(date,'1'),on(date,'2',{itemNo:'33'})],date,true);
 await collectDay(folder,async()=>[on(next,'3')],next,true);
 let view=smartView(folder);
 assert.deepEqual(view.products.map(p=>[p.id,p.name,p.first,p.missing]),[['456/22','시험 상품',date,2],['456/33','시험 상품',date,1]]);
 assert.equal(view.products[0].optionName,'색상: 블랙');
 const save=(v,revision=smartView(folder).revision)=>smartUnits(folder,{revision,...v},next);
 assert.equal(save({rows:[{id:'456/22',from:date,price:4000},{id:'456/33',from:date,price:5000},{id:'456/22',from:next,price:4500}],
  labels:{'456/33':' 파랑 '},shipping:{from:date,price:2700}}),true);
 view=smartView(folder);
 assert.deepEqual(view.days.map(d=>[d.goods,d.shipping]),[[18000,10800],[9000,5400]]);
 assert.equal(view.products.find(p=>p.id==='456/33').label,'파랑');
 assert.ok(view.products.every(p=>p.missing===0));
 // 휴대폰으로 보내는 자료에는 상품명·옵션 이름이 없다.
 assert.doesNotMatch(JSON.stringify(smartView(folder,true)),/시험|파랑|블랙|456/);
 // 날짜별로 직접 넣은 택배비가 우선하고, 그 저장이 기본값과 옵션 이름을 지우지 않는다.
 smartCosts(folder,{date,revision:view.revision,units:{},shipping:3000,share:true});
 view=smartView(folder);
 assert.deepEqual(view.days.map(d=>d.shipping),[3000,5400]);
 assert.equal(view.shipping.length,1);
 // 한 줄이라도 틀리면 아무것도 저장하지 않는다.
 const before=smartView(folder);
 for(const rows of [[{id:'456/22',from:date,price:1},{id:'999',from:date,price:1}],[{id:'456/22',from:'2027-01-03',price:1}],
  [{id:'456/22',from:date,price:-1}],[{id:'456/22',from:date,price:1},{id:'456/22',from:date,price:2}]])assert.throws(()=>save({rows}));
 assert.deepEqual(smartView(folder),before);
 assert.throws(()=>save({rows:[{id:'456/22',from:date,price:1}]},0),/다른 창/);
 save({rows:[{id:'456/22',from:next,price:null}],shipping:{from:date,price:null},labels:{'456/33':''}});
 view=smartView(folder);
 assert.equal(view.days[1].goods,8000);
 assert.equal(view.days[1].shipping,null);
 assert.equal(view.products.find(p=>p.id==='456/33').label,'');
});

test('옵션 이름은 저장하되 구매자가 쓴 글로 보이면 남기지 않는다',async t=>{
 const folder=folderFor(t);
 const on=(id,itemNo,productOption,d=date)=>{const o=order(id,{itemNo,productOption});o.content.order.paymentDate=d+'T10:00:00+09:00';return o;};
 await collectDay(folder,async()=>[on('1','22','색상: 블랙 / 사이즈: 80-120'),on('2','33','각인: 가나'),on('3','33','각인: 다라'),
   on('4','44','연락처: 010-0000-0000'),on('5',undefined,'문구: 마바')],date,false);
 const next='2027-01-02';
 await collectDay(folder,async()=>[on('6','22','색상: 블랙 / 사이즈: 80-120',next),on('7','55','각인: 사아',next)],next,false);
 await collectDay(folder,async()=>[on('8','55','각인: 자차','2027-01-03')],'2027-01-03',false);
 const text=JSON.stringify(smartView(folder));
 assert.match(text,/색상: 블랙/);
 for(const v of ['가나','다라','010-0000','마바','자차'])assert.ok(!text.includes(v),v);
});

test('이름 없이 저장된 상품은 최근에 팔린 하루만 다시 받아 이름을 채우고, 못 받으면 자동으로 되풀이하지 않는다',async t=>{
 const folder=folderFor(t),at=(d,id,v)=>{const o=order(id,v);o.content.order.paymentDate=d+'T10:00:00+09:00';return o;};
 const old={
   '2026-10-01':[at('2026-10-01','1',{itemNo:'22'}),at('2026-10-01','2',{itemNo:'33'})],
   '2026-10-05':[at('2026-10-05','3',{itemNo:'22'})],
   '2026-10-07':[at('2026-10-07','4',{productId:'789',itemNo:undefined})],
 };
 for(const [d,rows] of Object.entries(old))await collectDay(folder,async()=>rows,d,false);
 assert.deepEqual(nameDates(smartDays(folder)),[['2026-10-07',['789']],['2026-10-05',['456/22']],['2026-10-01',['456/33']]]);
 assert.ok(smartView(folder).products.every(p=>p.askName));
 const asked=[],now={at:Date.parse('2027-01-02T12:00:00+09:00')};
 let names=true;
 const start=()=>startNaver({folder,changed:()=>{},now:()=>now.at,vault:{exists:()=>true,read:async()=>({share:false})},pause:async()=>{},
   client:()=>async d=>{
     asked.push(d);
     return (old[d]??[]).map(o=>{
       const p=o.content.productOrder;
       return {...o,content:{...o.content,productOrder:{...p,...(names&&p.productId==='456'&&{productName:'시험 상품',productOption:'색상: '+p.itemNo})}}};
     });
   }});
 const runner=start();
 await runner.run({action:'auto'});
 // 최근 8일을 먼저 확인하고 이름이 빈 날을 이어서 받는다.
 assert.deepEqual(asked.slice(8),['2026-10-07','2026-10-05','2026-10-01']);
 const view=smartView(folder);
 assert.deepEqual(view.products.map(p=>[p.id,p.name,p.optionName,p.askName]).sort(),
   [['456/22','시험 상품','색상: 22',false],['456/33','시험 상품','색상: 33',false],['789','','',true]]);
 assert.match(runner.status().message,/2개의 이름을 채웠습니다\. 1개는/);
 assert.equal(runner.status().nameTried,undefined);
 await runner.close();
 // 이름을 주지 않은 상품은 다시 켜도 자동으로 묻지 않고, 단추를 누르면 다시 묻는다.
 asked.length=0;
 const again=start();
 await again.run({action:'auto'});
 assert.deepEqual(asked,[]);
 await again.run({action:'names'});
 assert.deepEqual(asked,['2026-10-07']);
 assert.deepEqual(again.status().outstanding,[]);
});
test('방금 자동 조회했어도 이름이 빈 날은 받고, 실패해도 미확인 날짜로 남기지 않는다',async t=>{
 const folder=folderFor(t),d='2026-10-05',row=order('3');
 row.content.order.paymentDate=d+'T10:00:00+09:00';
 let broken=true;
 const asked=[],runner=startNaver({folder,changed:()=>{},now:()=>Date.parse('2027-01-02T12:00:00+09:00'),
   vault:{exists:()=>true,read:async()=>({share:false})},pause:async()=>{},client:()=>async day=>{
     asked.push(day);
     if(day!==d)return [];
     if(broken)throw Error('offline');
     return [{...row,content:{...row.content,productOrder:{...row.content.productOrder,productName:'시험 상품',remainQuantity:1,remainPaymentAmount:10000}}}];
   }});
 await runner.run({action:'auto'});
 assert.equal(asked.length,8);
 await collectDay(folder,async()=>[row],d,false);
 await runner.run({action:'auto'});
 assert.deepEqual(asked.slice(8),[d]);
 assert.deepEqual(runner.status().outstanding,[]);
 assert.equal(smartView(folder).products[0].askName,true);
 broken=false;
 await runner.run({action:'auto'});
 assert.equal(smartView(folder).products[0].name,'시험 상품');
 // 다시 받은 날의 금액도 네이버의 지금 금액으로 맞춘다.
 assert.equal(smartView(folder).days.find(v=>v.date===d).amount,10000);
 await runner.run({action:'names'});
 assert.match(runner.status().message,/빠진 네이버 상품이 없습니다/);
});
