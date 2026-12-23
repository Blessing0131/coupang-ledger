import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore} from './store.mjs';
import {startYesterday,acceptReport} from './yesterday.mjs';
import {prepare,project} from './prepare-online.mjs';
import {monthTotals} from '../public/pc-ledger/math.mjs';

const time=Date.parse('2027-01-02T08:01:00+09:00'),day='2027-01-01';
const data=[['판매일','옵션 ID','상품명','판매방식','주문','매출(원)','판매량','총 매출(원)','총 판매수','총 취소 금액(원)','총 취소된 상품수','즉시 취소된 상품수'],
 [day,'1','가상','판매자배송',1,10000,1,10000,1,0,0,0]];
const ads={bytes:Buffer.from('날짜,집행 광고비(원)\n2026-12-31,123\n2027-01-01,0'),start:'2026-12-31',total:123,yesterday:0};
function fixture(t){
 const folder=mkdtempSync(join(tmpdir(),'open-check-'));
 const store=openStore(join(folder,'daily.sqlite3'));
 t.after(()=>{store.close();rmSync(folder,{force:true,recursive:true})});
 return {folder,store};
}
test('API 중복 실행 방지와 어제 두 자료 저장, 재실행, 광고비 0원',async t=>{
 const env=fixture(t);
 let calls=[],apiCalls=0,changes=0;
 const browser={connected:async()=>true,finish:async()=>{},close:async()=>{},get:async(kind,date)=>{
  calls.push([kind,date]);return kind==='ads'?ads:{bytes:Buffer.from('sample')};
 }};
 const start=()=>startYesterday({...env,browser,decode:async()=>data,api:async()=>{apiCalls++;return 0;},
   changed:()=>changes++,now:()=>time});
 const job=start();
 await Promise.all([job.run(),job.run()]);
 assert.deepEqual(calls,[['wing',day],['ads',day]]);
 assert.equal(apiCalls,1);assert.equal(changes,2);
 assert.equal(env.store.list()[0].amount,10000);
 assert.equal(env.store.settings().center[day],0);
 await job.close();
 const second=start();
 await second.run();
 assert.equal(calls.length,2);
 await second.run('retry');
 assert.equal(calls.length,4);
 assert.equal(env.store.list().length,1);
 assert.equal(changes,2);
 await second.close();
});
test('잘못된 날짜, 미표기, 정정은 덮어쓰지 않고 기존 기록을 보존한다',async t=>{
 const {store}=fixture(t);
 const apply=rows=>acceptReport('wing',{},day,time,store,null,async()=>rows);
 await assert.rejects(apply(data.map(r=>r.slice(1))));
 await assert.rejects(apply([data[0],data[1].with(0,'2026-12-31')]));
 await apply(data);
 await assert.rejects(apply([data[0],data[1].with(5,15000).with(7,15000)]),/conflict/);
 assert.equal(store.get(day).amount,10000);
 await assert.rejects(acceptReport('ads',{...ads,total:200},day,time,store,null));
 assert.equal(store.settings().center[day],undefined);
});
test('광고만 있는 날은 판매일로 집계하지 않고 예상 마진과 누락 경고에 반영한다',()=>{
 const v=project({ledger:[{date:day,quantity:1,amount:10000,margin:7000,center:0,items:[]},
  {date:'2027-01-02',quantity:null,amount:null,margin:null,center:300,items:[]}],rates:[],expenses:[]});
 assert.equal(v.rows.length,1);
 const result=monthTotals('2027-01',[...v.rows,...v.pending],[],'2027-01-03');
 assert.equal(result.estimate,6700);
 assert.deepEqual(result.warnings,['판매 자료 2일 누락','월 비용 입력 누락']);
});

test('날짜 없는 엑셀은 화면에서 확인한 날짜와 옵션 수가 같을 때만 허용',async t=>{
 const {store}=fixture(t);
 const apply=evidence=>acceptReport('wing',{evidence},day,time,store,null,async()=>data.map(row=>row.slice(1)));
 await assert.rejects(apply(undefined),/undated/);
 await assert.rejects(apply({day:'2026-12-31',options:1}),/undated/);
 await assert.rejects(apply({day,options:2}),/mismatch/);
 assert.equal(store.list().length,0);
 await apply({day,options:1});
 assert.equal(store.get(day).amount,10000);
});

const sale=amount=>[data[0].slice(1),['1','가상','판매자배송',1,amount,1,amount,1,0,0,0]];
function pastFixture(t,{dates,file,at=time,action='gaps'}){
 const env=fixture(t),calls=[];
 let pauses=0;
 const browser={connected:async()=>true,finish:async()=>{},close:async()=>{},get:async(kind,date)=>{
   calls.push(kind+' '+date);
   if(kind==='ads')return ads;
   const value=date===day?sale(10000):file(date);
   if(value instanceof Error)throw value;
   return {bytes:value,evidence:{day:date,options:1}};
 }};
 const clock={now:at};
 const start=()=>startYesterday({...env,browser,decode:async rows=>rows,api:async()=>0,now:()=>clock.now,pause:async()=>{pauses++;},
   gaps:()=>dates.filter(d=>!env.store.get(d)).map(date=>({date}))});
 const job=start();
 t.after(()=>job.close());
 return {...env,calls,job,start,clock,pauses:()=>pauses};
}
test('빠진 날은 어제를 확인한 뒤 최근 날짜부터 5일까지 받고 같은 날 다시 시도하지 않는다',async t=>{
 const dates=['2026-12-20','2026-12-21','2026-12-22','2026-12-23','2026-12-24','2026-12-25','2026-12-26'];
 const env=pastFixture(t,{dates,file:d=>sale(1000*Number(d.slice(8)))});
 let state=await env.job.run();
 assert.deepEqual(env.calls,['wing '+day,'ads '+day,...dates.slice(2).reverse().map(d=>'wing '+d)]);
 assert.equal(env.pauses(),4);
 assert.equal(env.store.get('2026-12-26').amount,26000);
 assert.equal(state.past['2026-12-22'].result,'받음');
 assert.match(state.pastNote,/5일을 받았습니다.*남은 날/);
 state=await env.job.run('gaps');
 assert.equal(env.store.get('2026-12-20').amount,20000);
 assert.equal((await env.job.run('gaps')).pastNote,'받을 날짜가 없습니다.');
});
test('새벽에 받은 지난 날짜는 잠정이 아니고, 어제만 잠정으로 남는다',async t=>{
 const env=pastFixture(t,{dates:['2026-12-30'],file:()=>sale(3000),at:time-3600000});
 await env.job.run();
 const {openConflicts}=await import('./conflicts.mjs');
 const book=openConflicts(env.folder);
 assert.equal(book.isEarly('wing','2026-12-30',env.store.get('2026-12-30')),false);
 assert.equal(book.isEarly('wing',day,env.store.get(day)),true);
});
test('지난 날짜의 파일이 화면과 다르거나 앞 날짜와 같으면 그날만 건너뛴다',async t=>{
 const env=pastFixture(t,{dates:['2026-12-28','2026-12-29','2026-12-30'],file:d=>d==='2026-12-29'?[...sale(7000),['2','가상','로켓그로스',0,0,0,0,0,0,0,0]]:sale(5000)});
 let state=await env.job.run('gaps');
 assert.match(state.past['2026-12-29'].result,/화면이 달라/);
 assert.equal(state.past['2026-12-28'].result,'받음');
 assert.equal(env.store.get('2026-12-29'),null);
 const same=pastFixture(t,{dates:['2026-12-29','2026-12-30'],file:()=>sale(5000)});
 state=await same.job.run('gaps');
 assert.match(state.past['2026-12-29'].result,/앞 날짜와 같은/);
 assert.deepEqual(same.store.list().map(d=>d.date),['2026-12-30']);
});
test('로그인이 끊기거나 화면을 못 찾으면 남은 날짜를 모두 멈추고, 자동 실행은 다음 날 다시 한다',async t=>{
 const env=pastFixture(t,{dates:['2026-12-28','2026-12-29','2026-12-30'],file:d=>d==='2026-12-29'?Error('account'):sale(5000)});
 let state=await env.job.run('gaps');
 assert.deepEqual(env.calls,['wing 2026-12-30','wing 2026-12-29']);
 assert.match(state.pastNote,/2026-12-29 자료를 받지 못해 멈췄습니다/);
 await env.job.run();
 assert.deepEqual(env.calls.slice(2),['wing '+day,'ads '+day,'wing 2026-12-28']);
 await env.job.close();
 const next=env.start();
 t.after(()=>next.close());
 await next.run('gaps');
 assert.deepEqual(env.calls.slice(5),['wing 2026-12-29']);
});
test('어제 자료를 받지 못하면 지난 날짜로 넘어가지 않는다',async t=>{
 const env=fixture(t),calls=[];
 const browser={connected:async()=>true,finish:async()=>{},close:async()=>{},get:async(kind,date)=>{calls.push(kind+' '+date);throw Error('control');}};
 const job=startYesterday({...env,browser,api:async()=>0,now:()=>time,pause:async()=>{},gaps:()=>[{date:'2026-12-30'}]});
 t.after(()=>job.close());
 await job.run();
 assert.deepEqual(calls,['wing '+day,'ads '+day]);
});

test('새벽에 받은 어제 자료는 오전 8시 이후 확인한 금액으로 바꾼다',async t=>{
 const env=fixture(t);
 let stamp=time-3600000,calls=0;
 const browser={connected:async()=>true,finish:async()=>{},close:async()=>{},get:async kind=>{
   calls++;
   if(kind==='wing')return {bytes:Buffer.from('sample')};
   return stamp<time?ads:{...ads,bytes:Buffer.from('날짜,집행 광고비(원)\n2026-12-31,123\n2027-01-01,456'),total:579,yesterday:456};
 }};
 const job=startYesterday({...env,now:()=>stamp,api:async()=>10,browser,decode:async()=>data});
 t.after(()=>job.close());
 assert.match((await job.run()).ads,/8시/);
 await job.run();
 assert.equal(calls,2);
 stamp=time;
 assert.match((await job.run()).ads,/확인 완료/);
 assert.equal(calls,4);
 assert.equal(env.store.settings().center[day],456);
 assert.equal(env.store.list().length,1);
});

test('수동 전체·어제·기간 실행은 날짜를 검증하고 기간 복구는 로그인 조회를 생략한다',async t=>{
 const env=fixture(t);
 const calls=[];
 const browser={connected:async()=>false,finish:async()=>{},close:async()=>{}};
 const job=startYesterday({...env,now:()=>time,api:async args=>{calls.push(args);return 0},browser});
 t.after(()=>job.close());
 await job.run('all');
 await job.run('retry');
 await job.run('range',{from:'2026-12-31',to:'2027-01-01'});
 for(const from of ['2026-12-32','2027-01-02','2025-12-30','--other']){
   await job.run('range',{from,to:'2027-01-01'});
 }
 assert.deepEqual(calls,[['--pc-all'],['--pc-range',day,day],['--pc-range','2026-12-31',day]]);
});

test('모바일 수집 상태는 허용된 시각과 결과만 전달한다',async()=>{
 const {publicChecks}=await import('./prepare-online.mjs');
 const checks=publicChecks({day,api:13,wing:{status:'failed',lastSuccess:time,path:'private'},ads:{status:'unexpected'},note:'private'});
 assert.equal(checks.wing.lastSuccess,time);
 assert.equal(checks.ads.status,'unknown');
 assert.equal(JSON.stringify(checks).includes('private'),false);
});
