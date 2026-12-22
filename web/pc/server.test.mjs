import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startLedger } from './server.mjs';
import { wingDay, mergeDay } from './wing.mjs';

const date = '2026-11-04';
const head = ['옵션 ID','상품명','판매방식','주문','매출(원)','판매량','총 매출(원)','총 판매수','총 취소 금액(원)','총 취소된 상품수','즉시 취소된 상품수'];
const item = [' 001 ', '시험용', '로켓그로스', 1, 6000, 2, 9000, 3, -3000, -1, -1];
const sheet = [head, item];

test('PC 조회 장부는 월을 선택한 주소로 새로고침할 수 있다',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'viewer-month-'));
  const app=await startLedger({file:join(folder,'test.sqlite3'),downloadsFolder:folder});
  t.after(async()=>{await app.close();rmSync(folder,{recursive:true,force:true})});
  const r=await fetch(app.url+'/pc-ledger/index.html?month=2026-11');
  assert.equal(r.status,200);
  assert.match(await r.text(),/id="sync"/);
  assert.equal((await fetch(app.url+'/pc-ledger/ledger.json?month=2026-11')).status,404);
});

test('판매일과 등급을 보존하고, 같은 ID라도 판매방식별로 한 번씩만 반영한다',()=>{
  assert.throws(()=>wingDay([[...head,'판매일'],[...item,'2026-11-03']],date));
  const seller=item.with(2,'판매자배송');
  const full=wingDay([[...head,'상품 등급'],[...item,'반품 상'],[...seller,'새상품']],date);
  assert.equal(full.amount,12000);
  assert.equal(full.items.find(x=>x.channel==='growth').grade,'반품 상');
  assert.throws(()=>mergeDay(wingDay(sheet,date),full,'seller'));
  assert.throws(()=>mergeDay(full,full,'growth'));
  assert.deepEqual(mergeDay(wingDay(sheet,date),full,'growth').items.find(x=>x.channel==='seller'),full.items.find(x=>x.channel==='seller'));
  assert.equal(mergeDay(wingDay(sheet,date),full,'growth').quantity,4);
});

test('하루 전체 판매량과 이미 반영한 취소를 보존한다', () => {
  const day = wingDay(sheet, date);
  assert.deepEqual([day.quantity,day.amount,day.items[0].vendorItemId,day.items[0].cancelAmount],[2,6000,'001',-3000]);
  const ret = wingDay([head,['2','반품','판매자배송',0,-3000,-1,0,0,-3000,-1,0]],date);
  assert.equal(ret.quantity,-1);
  for (const rows of [[head],[...sheet,item],[head,item.with(0,'')],[head,item.with(4,9000)],
    [head,item.with(2,'미상')],[head,item.with(7,4)],[head,item.with(8,'')],[[...head,'날짜'],[...item,'2026-11-03']]]) {
    assert.throws(()=>wingDay(rows,date));
  }
});

test('PC 전용 첫 실행, 접근 검사, 미리보기, 재등록, 종료 후 보존', async t => {
  const dir = mkdtempSync(join(tmpdir(),'pc-ledger-test-'));
  const file = join(dir,'pc.sqlite3');
  let app;
  t.after(async()=>{await app?.close(); rmSync(dir,{recursive:true,force:true});});
  app=await startLedger({file, decode:async()=>sheet});
  assert.match(app.url,/^http:\/\/127\.0\.0\.1:\d+$/);
  const page=await fetch(app.url);
  assert.match(page.headers.get('content-security-policy'),/default-src 'self'/);
  assert.match(await page.text(),/장부/);
  const state=async()=> (await fetch(app.url+'/api/state')).json();
  const initial=await state();
  assert.deepEqual(initial.days,[]);
  assert.equal(initial.path,file);
  const post=async (key,body,overrides={})=>fetch(app.url+'/api/'+key,{
    method:'POST',body,headers:{origin:app.url,'x-ledger-token':initial.token,'x-ledger-date':date,
      'content-type':key==='save'?'application/json':'application/octet-stream',...overrides}});
  assert.equal((await post('preview','a',{origin:'https://example.invalid'})).status,403);
  assert.equal((await post('preview','a',{'x-ledger-token':''})).status,403);
  assert.equal((await post('preview','a',{'x-ledger-date':'2099-02-31'})).status,400);
  const preview=async()=> (await post('preview','file')).json();
  const save=id=>post('save',JSON.stringify({id}));
  const first=await preview();
  assert.equal(first.day.amount,6000);
  assert.deepEqual((await state()).days,[]);
  assert.equal((await save(first.id)).status,200);
  assert.notEqual((await save(first.id)).status,200);
  assert.equal((await preview()).unchanged,true);
  const filePreview=async(source,body)=>(await post('files',body,{'x-ledger-source':source})).json();
  const rates=JSON.stringify([{id:'001',from:'2026-01-01',unitMargin:2000}]);
  const csv='날짜,집행 광고비(원)\n2026-11-04,800';
  const stale=await filePreview('center',csv);
  assert.equal((await save((await filePreview('rates',rates)).id)).status,200);
  assert.equal((await save(stale.id)).status,409);
  assert.equal((await save((await filePreview('center',csv)).id)).status,200);
  assert.equal((await filePreview('center',csv)).unchanged,true);
  const json={'content-type':'application/json'};
  const cost=JSON.stringify({kind:'expense',revision:2,month:'2026-11',category:'월세',amount:1000});
  assert.equal((await post('adjust',cost,json)).status,200);
  assert.equal((await post('adjust',cost,json)).status,409);
  const {path}=await (await post('backup','{}',json)).json();
  assert.notEqual(path,file);
  assert.match(path,/backup-v3/);
  await app.close();
  app=await startLedger({file});
  const reopened=await state();
  assert.notEqual(initial.token,reopened.token);
  assert.deepEqual(reopened.days,[first.day]);
  assert.equal(reopened.ledger[0].margin-reopened.ledger[0].center,3200);
  assert.equal(reopened.expenses[0].amount,1000);
  assert.equal((await post('preview','잘못된 파일',{'x-ledger-token':reopened.token})).status,400);
  assert.deepEqual((await state()).days,[first.day]);
});
