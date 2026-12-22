// The launcher owns only the server it started. Closing its pipe ends that server.
import { startLedger, defaultPath } from './web/pc/server.mjs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';

const test = process.argv.includes('--check');
const temp = test ? mkdtempSync(join(tmpdir(), 'ledger-win-')) : null;
const file = test ? join(temp, 'test.sqlite3') : defaultPath();
let app;
try {
  app = await startLedger({
    file, historyFile: join(dirname(file), 'history.json'), port: test ? 0 : 49273,
    ...(test ? {downloadsFolder: temp} : {})
  });
  process.stdout.write(app.url + '\n');
  await new Promise(resolve => {
    process.stdin.once('end', resolve);
    process.stdin.once('error', resolve);
    process.stdin.resume();
  });
} catch {
  process.exitCode = 1;
} finally {
  await app?.close();
  if (test) rmSync(temp, { recursive: true, force: true });
}
