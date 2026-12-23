// 실제 Windows 계정에서만 확인할 수 있는 것. 다른 운영체제에서는 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {startNaver} from './naver.mjs';

test('네이버 발급 정보는 Windows 계정으로 잠가 저장하고 다시 켜도 읽는다',{skip:process.platform!=='win32'},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'ledger 한글 '));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const id='app-'+randomUUID(),secret='가상-'+randomUUID();
  const seen=[];
  const start=()=>startNaver({folder,changed:()=>{},pause:async()=>{},client:config=>{seen.push(config);return async()=>[];}});
  await start().run({action:'connect',id,secret,share:false});
  const file=readFileSync(join(folder,'.naver.env'),'utf8');
  for(const value of [id,secret,Buffer.from(secret).toString('base64')])assert.equal(file.includes(value),false);
  const again=start();
  assert.equal(again.status().connected,true);
  await again.run({action:'recent'});
  assert.deepEqual(seen.at(-1),{id,secret,share:false});
  await again.run({action:'disconnect'});
  assert.equal(start().status().connected,false);
});
