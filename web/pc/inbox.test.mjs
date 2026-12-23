import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { startInbox } from './inbox.mjs';
import { openStore, StoreError } from './store.mjs';
import { startLedger } from './server.mjs';

const today = () => '2025-12-12';
const csv = (rows) => `날짜,집행 광고비(원)\n${rows}\n`;

async function createTempLedger(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-ledger-inbox-'));
  const store = openStore(join(root, 'ledger.sqlite'));
  const workers = [];
  t.after(async () => {
    for (const worker of workers) await worker.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const folder = join(root, '광고 받는 폴더');
  const start = (activeStore = store) => {
    const worker = startInbox({ folder, store: activeStore, today });
    workers.push(worker);
    return worker;
  };
  return { root, folder, store, start };
}

async function waitFor(check, message) {
  const expires = Date.now() + 12000;
  while (Date.now() < expires) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(message);
}

test('자정 한 줄만 있는 차트는 자동 등록하지 않고 직접 확인을 안내한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  await writeFile(join(folder, 'chart.csv'), 'DateTime,집행 광고비 (원)\n2025-12-01 00:00:00,500');
  const worker = start();
  await waitFor(() => worker.status().error?.includes('하루 전체'), '한 줄 차트 주의 안내가 없습니다.');
  assert.deepEqual(store.settings().center, {});
});

test('전용 폴더를 만들고 다운로드 완료 뒤에만 0원까지 반영한다', async (t) => {
  const { root, folder, store, start } = await createTempLedger(t);
  const worker = start();
  const target = join(folder, '광고센터.csv');
  const partial = `${target}.crdownload`;
  await waitFor(async () => (await stat(folder).catch(() => null))?.isDirectory(), '광고 폴더를 만들지 않았습니다.');
  await writeFile(join(root, '다른 폴더 파일.csv'), csv('2025-12-01,99'));
  await writeFile(partial, csv('2025-12-02,800'));
  await delay(2800);
  assert.deepEqual(store.settings().center, {});
  await writeFile(partial, csv('2025-12-03,0\n2025-12-02,800'));
  await rename(partial, target);
  await waitFor(() => store.settings().center['2025-12-03'] === 0, '다운로드 파일을 저장하지 않았습니다.');
  assert.deepEqual(store.settings().center, { '2025-12-02': 800, '2025-12-03': 0 });
  assert.deepEqual(worker.status(), { folder, lastSuccess: today(), lastReportDate: '2025-12-03', error: null });
});

test('직접 쓰는 파일은 안정된 뒤 반영하고 재시작 때 빠진 파일만 새로 저장한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  const target = join(folder, '열린 파일.csv');
  await writeFile(target, csv('2025-12-02,800'));
  const worker = start();
  await delay(700);
  assert.deepEqual(store.settings().center, {});
  await writeFile(target, csv('2025-12-02,825\n2025-12-03,900'));
  await waitFor(() => store.settings().center['2025-12-03'] === 900, '쓰기가 끝난 자료를 저장하지 않았습니다.');
  assert.equal(store.settings().center['2025-12-02'], 825);
  assert.equal(store.settings().revision, 1);
  await worker.close();
  await writeFile(join(folder, '꺼져 있을 때 받은 파일.csv'), csv('2025-12-04,210'));
  start();
  await waitFor(() => store.settings().center['2025-12-04'] === 210, '재시작 때 빠진 파일을 확인하지 않았습니다.');
  assert.equal(store.settings().revision, 2);
});

test('기존 금액이 다른 날짜만 그대로 두고 새 날짜는 저장하며 직접 가져오기를 안내한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  const target = join(folder, '수정된 파일.csv');
  await writeFile(target, csv('2025-12-02,100'));
  const worker = start();
  await waitFor(() => store.settings().center['2025-12-02'] === 100, '첫 광고비를 반영하지 않았습니다.');
  await writeFile(target, csv('2025-12-02,200\n2025-12-03,50'));
  await waitFor(() => worker.status().error?.includes('직접 가져오기'), '기존 금액과 충돌을 안내하지 않았습니다.');
  assert.deepEqual(store.settings().center, { '2025-12-02': 100, '2025-12-03': 50 });
  assert.equal(store.settings().revision, 2);
  assert.match(worker.status().error, /2025-12-02/);
  assert.equal(worker.status().lastReportDate, '2025-12-03');
});

test('잘못된 파일의 원인을 알리고 같은 파일을 고치면 다시 확인한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  const target = join(folder, '확인 필요.csv');
  await writeFile(target, csv('2025-12-02,-100'));
  const worker = start();
  await waitFor(() => worker.status().error?.includes('광고비를 확인'), '잘못된 금액을 안내하지 않았습니다.');
  assert.deepEqual(store.settings().center, {});
  await writeFile(target, csv('2025-12-02,100'));
  await waitFor(() => store.settings().center['2025-12-02'] === 100, '파일을 고친 뒤 다시 확인하지 않았습니다.');
  assert.equal(worker.status().error, null);
});

test('저장 실패 후 원본 파일을 그대로 다시 확인한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  await writeFile(join(folder, '저장 시험.csv'), csv('2025-12-02,500'));
  let unlocked = false;
  const worker = start({ ...store, configure: (...args) => {
    if (!unlocked) throw new StoreError('장부가 사용 중입니다.');
    return store.configure(...args);
  } });
  await waitFor(() => worker.status().error?.includes('장부가 사용 중'), '저장 실패를 안내하지 않았습니다.');
  assert.deepEqual(store.settings().center, {});
  unlocked = true;
  await waitFor(() => store.settings().center['2025-12-02'] === 500, '저장 상태가 돌아온 뒤 재시도하지 않았습니다.');
  assert.equal(worker.status().error, null);
});

test('파일별로 자동 재시도 세 번까지 하고 요청 시 원본을 다시 확인한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  const path = join(folder, '잠긴 파일.csv');
  const original = csv('2025-12-03,500');
  await writeFile(path, original);
  await writeFile(join(folder, '정상 파일.csv'), csv('2025-12-02,300'));
  let attempts = 0;
  let unlocked = false;
  const worker = start({ ...store, configure: (revision, config) => {
    if (config.center['2025-12-03'] === 500) {
      attempts++;
      if (!unlocked) throw new StoreError('장부가 사용 중입니다.');
    }
    return store.configure(revision, config);
  } });
  await waitFor(() => worker.status().error?.includes('자동으로 세 번'), '자동 재시도 한도를 안내하지 않았습니다.');
  assert.equal(attempts, 4);
  assert.deepEqual(store.settings().center, { '2025-12-02': 300 });
  assert.equal(worker.status().lastReportDate, '2025-12-02');
  assert.equal(await readFile(path, 'utf8'), original);

  unlocked = true;
  await delay(2700);
  assert.equal(attempts, 4);
  assert.equal(store.settings().center['2025-12-03'], undefined);
  await worker.retry();
  await waitFor(() => store.settings().center['2025-12-03'] === 500, '다시 확인한 자료를 저장하지 않았습니다.');
  assert.equal(attempts, 5);
  assert.equal(worker.status().lastReportDate, '2025-12-03');
  assert.equal(worker.status().error, null);
  assert.equal(await readFile(path, 'utf8'), original);
});

function adWorkbook(date=20251202, amount=800) {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const headings = ['날짜', '캠페인 ID', '광고비'].map((text, index) =>
    `<c r="${'ABC'[index]}1" t="inlineStr"><is><t>${text}</t></is></c>`).join('');
  const values = [date, 123, amount].map((number, index) => `<c r="${'ABC'[index]}2"><v>${number}</v></c>`).join('');
  const bytes = zipSync({
    '_rels/.rels': strToU8(`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="상품광고" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${main}"><sheetData><row r="1">${headings}</row><row r="2">${values}</row></sheetData></worksheet>`),
  });
  return bytes;
}

test('상품광고 엑셀을 보고서 출처로 반영한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await mkdir(folder);
  await writeFile(join(folder, '가상 상품광고.xlsx'), adWorkbook());
  start();
  await waitFor(() => store.settings().report['2025-12-02'] === 800, '상품광고 엑셀을 반영하지 않았습니다.');
  assert.deepEqual(store.settings().center, {});
});

test('다운로드는 동의한 업체의 전날부터 하루치만 검사하고 종료·재시작과 해제를 지킨다', async t=>{
  const root=await mkdtemp(join(tmpdir(),'ledger-download-test-'));
  const folder=join(root,'downloads');
  const file=join(root,'test.sqlite3');
  const name=(date,vendor='A12121212')=>vendor+'_pa_daily_keyword_'+date+'_'+date+'.xlsx';
  const put=(date,amount)=>writeFile(join(folder,name(date)),adWorkbook(date,amount));
  await mkdir(folder);
  let day=12;
  const run=()=>startLedger({file,downloadsFolder:folder,now:()=>Date.UTC(2025,11,day,1)});
  let app=await run();
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const state=async()=> (await fetch(app.url+'/api/state')).json();
  async function post(url,value,filename) {
    const {token}=await state();
    const headers={'x-ledger-token':token,origin:app.url,'content-type':'application/json'};
    if(filename) Object.assign(headers,{'x-ledger-source':'report','x-ledger-filename':filename,'content-type':'application/octet-stream'});
    const res=await fetch(app.url+'/api/'+url,{method:'POST',headers,body:filename?value:JSON.stringify(value)});
    return {status:res.status,...await res.json()};
  }
  const prior=await post('files',adWorkbook(),name(20251201));
  assert.equal(prior.eligibleDownloads,undefined);
  assert.equal((await post('save',{id:prior.id,enableDownloads:true})).status,400);
  const offer=()=>post('files',adWorkbook(),name(20251202));
  const first=await offer();
  assert.ok(first.eligibleDownloads && !first.eligibleDownloads.includes('12121212'));
  const manual=await post('save',{id:first.id});
  assert.equal(manual.downloads.enabled,false);
  const repeated=await offer();
  assert.equal(repeated.unchanged,true);
  const optIn=await post('save',{id:repeated.id,enableDownloads:true});
  assert.equal(optIn.downloads.since,'2025-12-11');
  await app.close();
  await put(20251210,999);
  await put(20251211,0);
  await put(20251212,700);
  await writeFile(join(folder,name(20251211,'A34343434')),adWorkbook(20251211,123));
  await writeFile(join(folder,'일반.csv'),csv('2025-12-11,555'));
  app=await run();
  await waitFor(async()=> (await state()).receipt.report===0,'재시작 후 전날 0원 반영 실패');
  const confirmed=await state();
  assert.equal(confirmed.revision,3);
  assert.equal(confirmed.receipt.center,null);
  assert.deepEqual(confirmed.ledger.map(r=>r.report),[800,0]);
  await put(20251211,880);
  day=13;
  await post('retry',{});
  await waitFor(async()=> (await state()).receipt.report===700,'다음날 자료 자동 반영 실패');
  const changed=await state();
  assert.match(changed.downloads.error,/기존 광고비/);
  assert.equal(changed.ledger[1].report,0);
  assert.equal((await post('stop-downloads',{revision:2})).status,409);
  const stopped=await post('stop-downloads',{revision:changed.revision});
  assert.equal(stopped.downloads.enabled,false);
  await app.close();
  day=14;
  await put(20251213,900);
  app=await run();
  await delay(3300);
  assert.equal((await state()).receipt.report,null);
  assert.equal((await state()).downloads.enabled,false);
});

test('다운로드에 같은 날 복수 파일이 있거나 실제 날짜가 다르면 보류한다',async t=>{
  const {folder,store}=await createTempLedger(t);
  await mkdir(folder);
  const vendor='A12121212';
  store.configure(0,{...store.settings(),downloads:{vendor,since:'2025-12-01'}});
  const base=vendor+'_pa_daily_keyword_20251210_20251210';
  await writeFile(join(folder,base+'.xlsx'),adWorkbook(20251210));
  await writeFile(join(folder,base+' (1).xlsx'),adWorkbook(20251210,123));
  const worker=startInbox({folder,store,today,downloads:true});
  try {
    await waitFor(()=>worker.status().error?.includes('여러 개'),'복수 파일 안내 누락');
    assert.deepEqual(store.settings().report,{});
    await rename(join(folder,base+' (1).xlsx'),join(folder,'보류.xlsx'));
    await writeFile(join(folder,base+'.xlsx'),adWorkbook(20251209));
    await worker.retry();
    await waitFor(()=>worker.status().error?.includes('실제 광고 날짜'),'다른 날짜가 처리됨');
    assert.deepEqual(store.settings().report,{});
  } finally { await worker.close(); }
});

test('전용 폴더 대신 연결된 다른 폴더는 읽지 않는다', async (t) => {
  const { root, folder, store, start } = await createTempLedger(t);
  const outside = join(root, '다른 폴더');
  await mkdir(outside);
  await writeFile(join(outside, '가상 광고.csv'), csv('2025-12-02,100'));
  try {
    await symlink(outside, folder, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
    t.skip('시험 환경에서 폴더 연결을 만들 권한이 없습니다.');
    return;
  }
  const worker = start();
  await waitFor(() => worker.status().error?.includes('폴더를 열지'), '폴더 연결을 거부하지 않았습니다.');
  assert.deepEqual(store.settings().center, {});
});

test('지정 위치에 파일이 있으면 그대로 두고 폴더 안내를 표시한다', async (t) => {
  const { folder, store, start } = await createTempLedger(t);
  await writeFile(folder, csv('2025-12-02,100'));
  const worker = start();
  await waitFor(() => worker.status().error?.includes('폴더를 열지'), '폴더 위치 오류를 안내하지 않았습니다.');
  assert.equal((await stat(folder)).isFile(), true);
  assert.deepEqual(store.settings().center, {});
});
