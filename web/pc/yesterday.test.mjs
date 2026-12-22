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

test('날짜 없는 엑셀은 하루 구간, 순매출과 순판매량이 일치할 때만 허용',async t=>{
 const {store}=fixture(t);
 const {salesEvidence}=await import('./browser-reports.mjs');
 const screen='조회일 2027.01.01 ~ 2027.01.01 순매출 10,000원 순판매량 1개';
 const apply=text=>acceptReport('wing',{evidence:salesEvidence(text,day)},day,time,store,null,async()=>data.map(row=>row.slice(1)));
 await assert.rejects(apply(screen.replace('2027.01.01','2026.12.31')),/undated/);
 await assert.rejects(apply(screen.replace('10,000','15,000')),/mismatch/);
 await assert.rejects(apply(screen.replace('1개','2개')),/mismatch/);
 await assert.rejects(apply(screen+' 순매출 10,000원'),/undated/);
 assert.equal(store.list().length,0);
 await apply(screen);
 assert.equal(store.get(day).amount,10000);
});

test('새벽에 받은 어제 자료는 오전 8시 이후 다시 확인하고 정정액은 보류한다',async t=>{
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
 assert.match((await job.run()).ads,/직접 대조/);
 assert.equal(calls,4);
 assert.equal(env.store.settings().center[day],0);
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
