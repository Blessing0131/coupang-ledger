import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore, StoreError } from './store.mjs';

function tempPath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-ledger-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'ledger.sqlite');
}

test('백업을 별도 파일로 열면 원래 자료가 복원되고 검산용 수정은 남지 않는다',t=>{
  const file=tempPath(t);
  const store=openStore(file);
  store.save(day(),null);
  store.configure(0,{...store.settings(),center:{'2026-11-02':800}});
  const backup=store.backup();
  store.save(day(undefined,4000),day());
  store.close();
  const before=readFileSync(backup);
  const demo=openStore(backup,{demo:true});
  demo.save(day(undefined,2000),day());
  assert.throws(()=>demo.backup(),StoreError);
  demo.close();
  assert.deepEqual(readFileSync(backup),before);
  const restored=openStore(backup);
  assert.deepEqual(restored.get(day().date),day());
  assert.equal(restored.settings().center[day().date],800);
  restored.close();
});

function day(date = '2026-11-02', amount = 3000) {
  return {
    date, amount, quantity: 1,
    items: [{ vendorItemId: '000123', name: '옵션', channel: 'seller', amount, quantity: 1 }],
  };
}

test('새 장부에 저장하고 다시 열면 날짜순으로 조회된다', (t) => {
  const path = join(dirname(tempPath(t)), '새 폴더', '장부.sqlite');
  const earlier = day();
  const later = day('2026-11-03');
  const first = openStore(path);
  try {
    assert.deepEqual(first.list(), []);
    assert.equal(first.get(earlier.date), null);
    assert.equal(first.save(later, null), true);
    assert.equal(first.save(earlier, null), true);
  } finally {
    first.close();
  }
  const second = openStore(path);
  try {
    assert.deepEqual(second.list(), [earlier, later]);
    assert.deepEqual(second.get(earlier.date), earlier);
  } finally {
    second.close();
  }
});

test('동일한 옵션을 다른 순서로 저장해도 이력을 늘리지 않으며 이전 내역으로 덮어쓰지 않는다', (t) => {
  const path = tempPath(t);
  const original = day();
  original.items.push({ ...original.items[0], vendorItemId: '000124' });
  const revised = day(original.date, 4000);
  const store = openStore(path);
  try {
    assert.equal(store.save(original, null), true);
    assert.equal(store.save({ ...original, items: [...original.items].reverse() }, null), false);
    assert.equal(store.save(revised, original), true);
    assert.throws(() => store.save(day(original.date, 5000), original), StoreError);
    assert.deepEqual(store.get(original.date), revised);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const history = db.prepare('SELECT previous, next FROM day_history ORDER BY id').all();
      assert.equal(history.length, 2);
      assert.equal(history[0].previous, null);
      assert.deepEqual(JSON.parse(history[1].previous), original);
      assert.deepEqual(JSON.parse(history[1].next), revised);
    } finally {
      db.close();
    }
  } finally {
    store.close();
  }
});

test('장부가 잠겼거나 이력 기록을 실패하면 기존 판매일을 유지한다', (t) => {
  const path = tempPath(t);
  const original = day();
  const revised = day(original.date, 4500);
  const store = openStore(path);
  const other = new DatabaseSync(path);
  try {
    store.save(original, null);
    other.exec('BEGIN EXCLUSIVE');
    assert.throws(() => openStore(path), { name: 'StoreError', message: /다른 프로그램/ });
    assert.throws(() => store.save(revised, original), { name: 'StoreError', message: /다른 프로그램/ });
    other.exec('ROLLBACK');
    other.exec("CREATE TRIGGER reject_history BEFORE INSERT ON day_history BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    assert.throws(() => store.save(revised, original), StoreError);
    assert.deepEqual(store.get(original.date), original);
    other.exec('DROP TRIGGER reject_history');
    assert.equal(store.save(revised, original), true);
  } finally {
    other.close();
    store.close();
  }
});

test('손상되거나 낯선 파일을 그대로 둔다', (t) => {
  const path = tempPath(t);
  const invalid = Buffer.from('다른 파일');
  writeFileSync(path, invalid);
  assert.throws(() => openStore(path), { name: 'StoreError', message: /손상/ });
  assert.deepEqual(readFileSync(path), invalid);
  const otherPath = `${path}.other`;
  const other = new DatabaseSync(otherPath);
  other.exec('CREATE TABLE other (id INTEGER PRIMARY KEY)');
  other.close();
  const before = readFileSync(otherPath);
  assert.throws(() => openStore(otherPath), { name: 'StoreError', message: /장부 파일인지/ });
  assert.deepEqual(readFileSync(otherPath), before);
});

test('이전 장부 구조를 백업한 뒤 올리고 지원하지 않는 버전은 그대로 둔다', (t) => {
  const path = tempPath(t);
  const original = day();
  const store = openStore(path);
  store.save(original, null);
  store.close();
  const old = new DatabaseSync(path);
  old.exec('DROP TABLE settings_history; DROP TABLE day_history; PRAGMA user_version = 1');
  old.close();

  const upgraded = openStore(path);
  try {
    assert.deepEqual(upgraded.get(original.date), original);
  } finally {
    upgraded.close();
  }
  const backupNames = readdirSync(dirname(path)).filter((name) => name.includes('backup-v1'));
  assert.equal(backupNames.length, 1);
  const backup = new DatabaseSync(join(dirname(path), backupNames[0]), { readOnly: true });
  try {
    assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 1);
    assert.deepEqual(JSON.parse(backup.prepare('SELECT payload FROM days').get().payload), original);
  } finally {
    backup.close();
  }

  const newer = new DatabaseSync(path);
  newer.exec('PRAGMA user_version = 999');
  newer.close();
  const before = readFileSync(path);
  assert.throws(() => openStore(path), { name: 'StoreError', message: /새 버전/ });
  assert.deepEqual(readFileSync(path), before);
});

test('설정은 이력을 보존하고 오래된 저장을 막는다',t=>{
  const path=tempPath(t);
  const store=openStore(path);
  try {
    const empty=store.settings();
    const next={...empty,center:{'2026-11-01':0}};
    assert.equal(store.configure(0,next),true);
    assert.equal(store.configure(1,next),false);
    assert.throws(()=>store.configure(0,empty),StoreError);
    assert.deepEqual(store.settings(),{...next,revision:1});
  } finally {store.close();}
});
