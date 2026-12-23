import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {startOnlineSync} from './online-sync.mjs';

const base='https://example.supabase.co';
const bucket='pc-ledger-private';
const item='/storage/v1/object/'+bucket+'/snapshots/ledger-2026.json';
const row={date:'2026-01-01',quantity:3,amount:25000,items:[],margin:5000,ad:null};
const sample=()=>({data:{rows:[{...row}],expenses:[],rates:[]},confirmations:[['2026-04',100]]});
const stored=()=>({version:1,updatedAt:'2026-01-01T00:00:00.000Z',...sample()});
function fixture(t) {
  const folder=mkdtempSync(join(tmpdir(),'ledger-sync-'));
  const envFile=join(folder,'.env');
  const key=randomUUID();
  const setEnv=(url=base+'/rest/v1/',enabled=1)=>writeFileSync(envFile,
    ['PC_LEDGER_SYNC='+enabled,'SUPABASE_URL='+url,'SUPABASE_SECRET_KEY='+key].join('\n'));
  setEnv();
  const remote={calls:[],meta:{id:bucket,public:false},snapshot:null};
  const local=sample();
  const clients=[];
  async function fake(url,options) {
    remote.calls.push({url,options});
    if (url===base+'/storage/v1/bucket/'+bucket) return Response.json(remote.meta);
    if (url!==base+item) throw new Error('Unexpected request');
    if (options.method==='POST') {
      remote.snapshot=JSON.parse(options.body);
      if (remote.loseResponse) throw new Error(key);
      if (remote.badResponse) remote.snapshot.data.rows[0].amount=0;
      return Response.json({Key:item});
    }
    if (remote.failRead) return Response.json({message:key},{status:remote.failRead});
    return remote.snapshot?Response.json(remote.snapshot):
      Response.json({statusCode:'404',message:'Object not found'},{status:400});
  }
  function start(opts={}) {
    const client=startOnlineSync({folder,envFile,fetchImpl:fake,prepareImpl:()=>local,...opts});
    clients.push(client);
    return client;
  }
  t.after(()=>Promise.all(clients.map(c=>c.close())));
  process.on('exit',()=>rmSync(folder,{force:true,recursive:true}));
  return {folder,start,remote,local,key,setEnv,posts:()=>remote.calls.filter(c=>c.options.method==='POST')};
}

test('private storage only, startup + verified write, restart, changed row and dedup',async t=>{
  const {start,remote,local,posts,key}=fixture(t);
  const client=start();
  await Promise.all([client.retry(),client.retry()]);
  assert.equal(client.status().state,'synced');
  assert.equal(remote.calls.length,4);
  assert.equal(remote.calls[0].url,base+'/storage/v1/bucket/'+bucket);
  assert.equal(posts()[0].options.headers['x-upsert'],'false');
  assert.equal(remote.snapshot.version,1);
  assert.equal(remote.snapshot.updatedAt,client.status().updatedAt);
  assert.deepEqual(remote.snapshot.data,local.data);
  assert.deepEqual(remote.snapshot.confirmations,local.confirmations);
  for(const {url,options} of remote.calls) {
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.apikey,key);
    assert.ok(!url.includes(key) && !options.body?.includes(key));
  }
  await client.retry();
  assert.equal(remote.calls.length,4);
  await client.close();
  const reopened=start();
  await reopened.retry();
  assert.equal(posts().length,1);
  local.data.rows[0].ad=0;
  await reopened.retry();
  assert.equal(posts().length,2);
  assert.equal(posts()[1].options.headers['x-upsert'],'true');
  assert.equal(remote.snapshot.data.rows[0].ad,0);
  assert.equal(reopened.status().state,'synced');
});
test('disabled and malformed config never upload or expose a key',async t=>{
  const {start,setEnv,remote,key}=fixture(t);
  setEnv(base,0);
  const client=start();
  assert.equal((await client.retry()).state,'disabled');
  for(const url of [base+'.example.com',base+'@example.com',base+'/rest/v1/../',base.replace('https','http')]) {
    setEnv(url);
    assert.equal((await client.retry()).state,'error');
    assert.ok(!JSON.stringify(client.status()).includes(key));
  }
  assert.equal(remote.calls.length,0);
});
test('separate credentials are read only after opt-in and never merged with the local file',async t=>{
  const {folder,start,setEnv,remote}=fixture(t);
  const credentialsFile=join(folder,'collector.env');
  setEnv(base,0);
  const client=start({credentialsFile});
  assert.equal((await client.retry()).state,'disabled');
  setEnv();
  assert.equal((await client.retry()).state,'error');
  writeFileSync(credentialsFile,'SUPABASE_URL='+base);
  assert.equal((await client.retry()).state,'error');
  assert.equal(remote.calls.length,0);
  const token='sb_secret_'+randomUUID();
  writeFileSync(credentialsFile,'PC_LEDGER_SYNC=0\nSUPABASE_URL='+base+'/rest/v1\nSUPABASE_SECRET_KEY='+token);
  setEnv('https://wrong.supabase.co');
  assert.equal((await client.retry()).state,'synced');
  for (const {url,options} of remote.calls) {
    assert.ok(url.startsWith(base+'/'));
    assert.ok(options.headers.apikey===token && !options.headers.Authorization);
  }
  assert.ok(!JSON.stringify(client.status()).includes(token));
});
test('public bucket, read errors, corrupt prior dates, and data loss block writes',async t=>{
  const {start,remote,posts,key,local}=fixture(t);
  remote.meta.public=true;
  const client=start();
  assert.equal((await client.retry()).state,'error');
  assert.equal(remote.calls.length,1);
  remote.meta.public=false;
  for(const code of [400,401,403,404,500]) {
    remote.failRead=code;
    assert.equal((await client.retry()).state,'error');
    assert.ok(!JSON.stringify(client.status()).includes(key));
  }
  remote.failRead=null;
  remote.snapshot={version:99};
  assert.equal((await client.retry()).state,'error');
  remote.snapshot=stored();
  remote.snapshot.data.rows.push({...row,date:'2026-01-02'});
  assert.equal((await client.retry()).state,'error');
  remote.snapshot=stored();
  local.confirmations=[];
  assert.equal((await client.retry()).state,'error');
  assert.equal(posts().length,0);
});
test('lost upload response, stale readback, retry and shutdown',async t=>{
  const {start,remote,local,posts,key}=fixture(t);
  remote.loseResponse=true;
  const client=start();
  assert.equal((await client.retry()).state,'error');
  assert.ok(!JSON.stringify(client.status()).includes(key));
  remote.loseResponse=false;
  assert.equal((await client.retry()).state,'synced');
  assert.equal(posts().length,1);
  local.data.expenses.push({month:'2026-01',category:'택배비',amount:200});
  remote.badResponse=true;
  assert.equal((await client.retry()).state,'error');
  remote.badResponse=false;
  assert.equal((await client.retry()).state,'synced');
  assert.deepEqual(remote.snapshot.data,local.data);
  await client.close();
  const count=remote.calls.length;
  assert.equal((await client.retry()).state,'closed');
  assert.equal(remote.calls.length,count);
});
test('edits during network read wait for the next stable copy',async t=>{
  const {start,local,posts}=fixture(t);
  let calls=0;
  const client=start({prepareImpl:()=>{
    if(++calls===2)local.data.rows[0].margin=100;
    return local;
  }});
  assert.equal((await client.retry()).state,'error');
  assert.equal(posts().length,0);
  assert.equal((await client.retry()).state,'synced');
  assert.equal(posts().length,1);
});

test('the viewer fetches verified cloud data only, without any keys',async t=>{
  const {start,remote,local,key,posts}=fixture(t);
  const client=start();
  await client.retry();
  const saved=await client.readRemote();
  assert.deepEqual(saved.data,local.data);
  assert.equal(JSON.stringify(saved).includes(key),false);
  remote.snapshot.data.rows[0].amount+=1;
  await assert.rejects(client.readRemote());
  remote.failRead=403;
  await assert.rejects(client.readRemote());
  assert.equal(posts().length,1);
  await client.close();
  await assert.rejects(client.readRemote());
});
test('timer uploads an edited margin once without manual retry', async t=>{
  const {start,remote,local,posts}=fixture(t);
  const client=start({intervalMs:25});
  await client.retry();
  local.data.rows[0].margin=999;
  for(let i=0;posts().length<2&&i<100;i++)await new Promise(r=>setTimeout(r,25));
  assert.equal(remote.snapshot.data.rows[0].margin,999);
  await new Promise(r=>setTimeout(r,80));
  assert.equal(posts().length,2);
});

test('local edits trigger a background refresh and manual retries verify the destination',async t=>{
  const {start,remote,local,posts}=fixture(t);
  const client=start();
  await client.retry();
  local.data.rows[0].margin=123;
  client.changed();
  assert.equal(client.status().state,'pending');
  await client.retry();
  assert.equal(remote.snapshot.data.rows[0].margin,123);
  remote.meta.public=true;
  assert.equal((await client.retry(true)).state,'error');
  assert.equal(posts().length,2);
});

test('12월 원본 유지, 새해 오프라인 저장과 재연결, 재시작 후 중복 전송 방지',async t=>{
  const {folder,start,remote,posts}=fixture(t);
  const {openStore}=await import('./store.mjs');
  const {prepare}=await import('./prepare-online.mjs');
  const {wingDay}=await import('./wing.mjs');
  const db=openStore(join(folder,'daily.sqlite3'));
  t.after(()=>db.close());
  const dec='2026-12-31', jan='2027-01-01';
  const sale=(date,amount)=>wingDay([
    ['옵션 ID','상품명','판매방식','주문','매출(원)','판매량','총 매출(원)','총 판매수','총 취소 금액(원)','총 취소된 상품수','즉시 취소된 상품수'],
    ['1','가상 상품','판매자배송',1,amount,1,amount,1,0,0,0]],date);
  writeFileSync(join(folder,'history.json'),JSON.stringify({
    version:1,sales:[],orders:[],center:{},archiveAds:{},workbook:{},expenses:[],
    rates:[{id:'1',from:dec,unitMargin:2300,parcel:2700}]}));
  db.save(sale(dec,10000),null);
  const client=start({prepareImpl:prepare});
  assert.equal((await client.retry()).state,'synced');
  const initial=remote.snapshot;
  remote.failRead=503;
  db.save(sale(jan,20000),null);
  assert.equal(db.save(sale(jan,20000),null),false);
  db.configure(0,{...db.settings(),rates:[{id:'1',from:jan,unitMargin:8000,parcel:0}],
    expenses:[{month:'2026-12',category:'택배비',amount:4500},{month:'2027-01',category:'택배비',amount:0}]});
  writeFileSync(join(folder,'confirmed-ads.json'),JSON.stringify({'2026-12':900,'2027-01':1200}));
  client.changed();
  assert.equal((await client.retry()).state,'error');
  assert.equal(remote.snapshot,initial);
  remote.failRead=null;
  assert.equal((await client.retry()).state,'synced');
  const {data,confirmations}=await client.readRemote();
  assert.deepEqual(data.rows.map(d=>[d.date,d.amount,d.margin]),[[dec,10000,5000],[jan,20000,8000]]);
  assert.deepEqual(data.expenses.map(e=>[e.month,e.amount]),[['2026-12',4500],['2027-01',0]]);
  assert.deepEqual(confirmations,[['2026-12',900],['2027-01',1200]]);
  assert.equal(data.rates.at(-1).from,jan);
  await client.close();
  const restarted=start({prepareImpl:prepare});
  assert.equal((await restarted.retry()).state,'synced');
  assert.equal(posts().length,2);
});

test('여러 해 저장본이 3 MiB를 넘으면 마지막 파일을 덮어쓰지 않는다',async t=>{
  const {start,local,remote,posts}=fixture(t);
  const client=start();
  await client.retry();
  const prior=remote.snapshot;
  local.data.rows.push({...row,date:'2027-01-01',items:[{name:'가'.repeat(1024*1024)}]});
  const result=await client.retry();
  assert.equal(result.state,'error');
  assert.match(result.message,/3 MiB/);
  assert.equal(posts().length,1);
  assert.equal(remote.snapshot,prior);
});

test('판매 없는 날의 광고 0원·수기 마진은 모바일에 별도로 전달하고 판매 건수는 유지',async t=>{
  const {local,start,posts}=fixture(t);
  local.data.pending=[{date:'2027-01-01',ad:0,margin:6500}];
  const client=start();
  await client.retry();
  const {data}=await client.readRemote();
  assert.deepEqual(data.pending,local.data.pending);
  assert.equal(data.rows.length,1);
  await client.retry();
  assert.equal(posts().length,1);
});

test('오프라인 재시작 중 다른 PC가 같은 판매일을 바꿨으면 덮어쓰지 않는다',async t=>{
  const {start,remote,local,posts}=fixture(t);
  const first=start();
  await first.retry();
  await first.close();
  local.data.rows[0].margin=6500;
  remote.snapshot.data.rows[0].margin=8000;
  remote.snapshot.updatedAt='2027-01-02T13:00:00.000Z';
  const client=start();
  const status=await client.retry();
  assert.equal(status.state,'error');
  assert.match(status.message,/다른/);
  assert.equal(remote.snapshot.data.rows[0].margin,8000);
  assert.equal(posts().length,1);
});

test('스마트스토어는 동의한 일별 합계만 공유하고 주문번호나 원본 유실은 막는다',async t=>{
  const {start,local,posts,remote}=fixture(t);
  local.data.smart=[{date:'2027-01-01',quantity:2,amount:42000}];
  const client=start();
  assert.equal((await client.retry()).state,'synced');
  assert.deepEqual((await client.readRemote()).data.smart,local.data.smart);
  local.data.smart[0].line='1234';
  assert.equal((await client.retry()).state,'error');
  delete local.data.smart;
  assert.equal((await client.retry()).state,'error');
  assert.equal(remote.snapshot.data.smart[0].amount,42000);
  assert.equal(posts().length,1);
});

test('네이버 일별 비용과 갱신 실패 표시만 공유하고 자유 문구와 상품 식별자는 거부한다',async t=>{
  const {start,local,posts}=fixture(t);
  local.data.smart=[{date:'2027-01-01',quantity:1,amount:20000,goods:8000,shipping:0,ad:null,fee:1000,extra:0,
    review:false,estimatedFee:true,stale:true}];
  const client=start();
  assert.equal((await client.retry()).state,'synced');
  assert.deepEqual((await client.readRemote()).data.smart,local.data.smart);
  for(const key of ['goods','product','line','estimatedFee','option','channel']){
    const original=local.data.smart[0];
    local.data.smart[0]={...original,[key]:'not-for-ledger'};
    assert.equal((await client.retry()).state,'error');
    local.data.smart[0]=original;
  }
  assert.equal(posts().length,1);
});
