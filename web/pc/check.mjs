import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { startLedger } from './server.mjs';

// Use the same Node binary and dependencies as the Windows launcher.
const dir = mkdtempSync(join(tmpdir(),'ledger-self-check-'));
let server;
try {
  server = await startLedger({file:join(dir,'test.sqlite3')});
  const response = await fetch(server.url+'/api/state');
  const data = await response.json();
  assert.deepEqual(data.ledger,[]);
  for (const asset of ['/','/app.js','/style.css']) {
    assert.equal((await fetch(server.url+asset)).status,200);
  }
  console.log('PC 장부 시작 검사 통과');
} finally {
  await server?.close();
  rmSync(dir,{force:true,recursive:true});
}
