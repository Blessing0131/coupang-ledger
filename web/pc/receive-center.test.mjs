import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, mkdir, writeFile, readFile, rm, utimes } from 'node:fs/promises';
import { receiveCenter } from './receive-center.mjs';
import { openStore } from './store.mjs';

test('업체와 금액 검증, 폴더 수신, 이전 금액 보존, 중복과 0원 및 재시작',async t=>{
  const base=await mkdtemp(join(tmpdir(),'ads-collect-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'pc'),downloads=join(base,'downloads'),name='chart (1).csv';
  const now=Date.parse('2026-06-03T10:00:00+09:00');
  const input={downloads,root,name,vendor:'A12345678',start:'2026-06-01',total:300,yesterday:0,now};
  await mkdir(downloads);
  await writeFile(join(downloads,'A12345678_pa_daily_keyword_20260501_20260502.xlsx'),'');
  const source=join(downloads,name);
  const csv='DateTime,집행 광고비 (원),광고 전환 매출 (원)\n2026-06-01 00:00:00,300,500\n2026-06-02 00:00:00,0,200';
  await writeFile(source,csv);
  await utimes(source,new Date(now-1000),new Date(now-1000));
  await assert.rejects(receiveCenter({...input,vendor:'A87654321'}),/업체/);
  await assert.rejects(receiveCenter({...input,total:500}),/금액/);
  await assert.rejects(receiveCenter({...input,now:now+86400000}),/오늘/);
  await mkdir(root);
  await mkdir(join(root,'광고받기'));
  await writeFile(join(root,'광고받기','other.csv'),'날짜,집행 광고비\n2026-05-31,123');
  assert.equal((await receiveCenter(input)).added,2);
  assert.equal((await receiveCenter(input)).added,0);
  assert.equal(await readFile(source,'utf8'),csv);
  await writeFile(source,csv.replace(',300,',',333,'));
  await utimes(source,new Date(now-1000),new Date(now-1000));
  await assert.rejects(receiveCenter({...input,total:333}),/기존 광고비/);
  const db=openStore(join(root,'daily.sqlite3'));
  try {
    const s=db.settings();
    assert.equal(s.revision,1);
    assert.deepEqual(s.center,{'2026-06-01':300,'2026-06-02':0});
  } finally {db.close();}
});
