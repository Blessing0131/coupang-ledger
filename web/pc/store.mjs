import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, parse } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const APPLICATION_ID = 0x43504c47;
const VERSION = 3;
const CONFIG_TABLE = `CREATE TABLE settings_history (
  revision INTEGER PRIMARY KEY,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT`;
const DAYS_TABLE = `CREATE TABLE days (
  date TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT`;
const HISTORY_TABLE = `CREATE TABLE day_history (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL REFERENCES days(date),
  previous TEXT CHECK (json_valid(previous) OR previous IS NULL),
  next TEXT NOT NULL CHECK (json_valid(next)),
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT`;

export class StoreError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'StoreError';
  }
}

function storageOperation(action, operation) {
  try {
    return operation();
  } catch (error) {
    const sqliteCode = typeof error.errcode === 'number' ? error.errcode & 0xff : null;
    if ([5, 6].includes(sqliteCode) || error.code === 'EBUSY') {
      throw new StoreError('다른 프로그램이 장부를 사용 중입니다. 그 프로그램을 닫고 다시 시도해 주세요.', { cause: error });
    }
    if ([11, 26].includes(sqliteCode)) {
      throw new StoreError('장부 파일이 손상되었거나 열 수 없습니다. 장부 파일을 따로 보관하고 백업 파일을 확인해 주세요.', { cause: error });
    }
    const sqliteStorageErrors = [3, 8, 10, 13, 14, 19, 23];
    const fileStorageErrors = ['EACCES', 'EDQUOT', 'EIO', 'EISDIR', 'ENOENT', 'ENOSPC', 'ENOTDIR', 'EPERM', 'EROFS'];
    if (sqliteStorageErrors.includes(sqliteCode) || fileStorageErrors.includes(error.code)) {
      throw new StoreError(`장부를 ${action} 못했습니다. 저장 폴더의 권한과 남은 용량을 확인하고 다시 시도해 주세요.`, { cause: error });
    }
    throw error;
  }
}

function inTransaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function withReadOnlyDatabase(path, operation) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return operation(db);
  } finally {
    db.close();
  }
}

function checkSchema(db) {
  const applicationId = db.prepare('PRAGMA application_id').get().application_id;
  if (applicationId !== APPLICATION_ID) {
    throw new StoreError('이 파일이 PC 장부 파일인지 확인해 주세요.');
  }
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > VERSION) {
    throw new StoreError('이 장부는 더 새 버전에서 저장했습니다. PC 장부를 업데이트한 뒤 열어 주세요.');
  }
  const expected = version === 1 ? [DAYS_TABLE] : [HISTORY_TABLE, DAYS_TABLE];
  if (version===3) expected.push(CONFIG_TABLE);
  const tables = db.prepare(`
    SELECT type, sql FROM sqlite_schema
    WHERE substr(name, 1, 7) <> 'sqlite_'
    ORDER BY name
  `).all();
  if (![1, 2, VERSION].includes(version) || tables.length !== expected.length ||
    tables.some(({ type, sql }, index) => type !== 'table' || sql !== expected[index])) {
    throw new StoreError('장부 파일인지 확인해 주세요. 파일 구조를 읽을 수 없어 백업 파일을 확인해야 합니다.');
  }
  return version;
}

function checkIntegrity(db) {
  const result = db.prepare('PRAGMA quick_check').all();
  if (result.length !== 1 || result[0].quick_check !== 'ok') {
    throw new StoreError('장부 파일이 손상되었습니다. 장부 파일을 따로 보관하고 백업 파일을 확인해 주세요.');
  }
}

function backupCopy(path,version) {
    const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
    const backup = `${path}.backup-v${version}-${timestamp}-${randomUUID()}`;
    const pending = `${backup}.pending`;
    storageOperation('백업하지', () => {
      try {
        withReadOnlyDatabase(path, (source) => source.prepare('VACUUM INTO ?').run(pending));
        withReadOnlyDatabase(pending, (copy) => {
          checkSchema(copy);
          checkIntegrity(copy);
        });
        renameSync(pending, backup);
      } finally {
        rmSync(pending, { force: true });
      }
    });
    return backup;
}

function migrate(db, path) {
  inTransaction(db, () => {
    const version = checkSchema(db);
    if (version === VERSION) return;
    backupCopy(path,version);
    if (version===1) db.exec(HISTORY_TABLE);
    db.exec(`${CONFIG_TABLE}; PRAGMA user_version = ${VERSION}`);
  });
}

function canonicalJson(value) {
  return JSON.stringify(value, (_key, entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]]));
  });
}

function dayPayload(day) {
  const items = day.items.map(canonicalJson).sort().map((item) => JSON.parse(item));
  return canonicalJson({ ...day, items });
}

export function sameDay(a,b) {
  return !!a && !!b && dayPayload(a)===dayPayload(b);
}

export function openStore(path, {demo=false}={}) {
  if (typeof path !== 'string' || !isAbsolute(path) || (process.platform === 'win32' && parse(path).root.length === 1)) {
    throw new StoreError('PC 장부 파일의 전체 경로를 확인해 주세요.');
  }

  return storageOperation('열지', () => {
    let created = false;
    if (!demo) {
      mkdirSync(dirname(path), { recursive: true });
      try {
        closeSync(openSync(path, 'wx', 0o600));
        created = true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }

    if (!created) {
      const file = statSync(path);
      if (!file.isFile() || file.size === 0) {
        throw new StoreError('장부 파일이 비어 있거나 손상되었습니다. 장부 파일과 백업 파일을 확인해 주세요.');
      }
      withReadOnlyDatabase(path, (existing) => {
        checkSchema(existing);
        checkIntegrity(existing);
      });
    }

    const db = new DatabaseSync(demo ? ':memory:' : path);
    try {
      if (created || demo) {
        inTransaction(db, () => db.exec(`
          ${DAYS_TABLE};
          ${HISTORY_TABLE};
          ${CONFIG_TABLE};
          PRAGMA application_id = ${APPLICATION_ID};
          PRAGMA user_version = ${VERSION};
        `));
        if (demo) withReadOnlyDatabase(path, source=>{
          if(checkSchema(source)!==VERSION) throw new StoreError('검산용 파일 버전을 확인해 주세요.');
          const insert=db.prepare('INSERT INTO days SELECT ?, ?');
          for(const row of source.prepare('SELECT date,payload FROM days').iterate()) insert.run(row.date,row.payload);
          const settings=source.prepare('SELECT revision,payload FROM settings_history ORDER BY revision DESC LIMIT 1').get();
          // 번호를 그대로 옮겨야 읽기용 사본으로 연 화면에서도 저장 시점의 충돌을 바르게 가린다.
          if(settings) db.prepare('INSERT INTO settings_history(revision,payload) VALUES (?,?)').run(settings.revision,settings.payload);
        });
      } else if (checkSchema(db) < VERSION) {
        migrate(db, path);
      }

      const allDays = db.prepare('SELECT payload FROM days ORDER BY date');
      const oneDay = db.prepare('SELECT payload FROM days WHERE date = ?');
      const upsert = db.prepare(`
        INSERT INTO days (date, payload) VALUES (?, ?)
        ON CONFLICT (date) DO UPDATE SET payload = excluded.payload
      `);
      const addHistory = db.prepare('INSERT INTO day_history (date, previous, next) VALUES (?, ?, ?)');

      const readConfig=db.prepare('SELECT revision, payload FROM settings_history ORDER BY revision DESC LIMIT 1');
      const insertConfig=db.prepare('INSERT INTO settings_history(payload) VALUES (?)');
      const settings=()=>{
        const record=readConfig.get();
        return record?{...JSON.parse(record.payload),revision:record.revision}:{revision:0,rates:[],expenses:[],center:{},report:{}};
      };
      return {
        backup:()=>{
          if(demo) throw new StoreError('검산용 장부에서는 백업할 수 없습니다.');
          return backupCopy(path,VERSION);
        },
        settings:()=>storageOperation('읽지',settings),
        configure:(revision,config)=>storageOperation('저장하지',()=>inTransaction(db,()=>{
          const current=settings();
          if (current.revision!==revision) throw new StoreError('다른 창에서 설정을 바꿨습니다. 새로고침 후 다시 확인해 주세요.');
          const {revision:unused,...saved}=current;
          const {rates,expenses,center,report}=config;
          const manual=config.manual??current.manual;
          const naver=config.naver??current.naver;
          const next=canonicalJson({rates,expenses,center,report,...(config.downloads && {downloads:config.downloads}),
            ...(manual && Object.keys(manual).length && {manual}),
            ...(naver && Object.keys(naver).length && {naver})});
          if (next===canonicalJson(saved)) return false;
          insertConfig.run(next);
          return true;
        })),
        list: () => storageOperation('읽지', () => allDays.all().map(({ payload }) => JSON.parse(payload))),
        get: (date) => storageOperation('읽지', () => {
          const row = oneDay.get(date);
          return row ? JSON.parse(row.payload) : null;
        }),
        save: (day, previous) => storageOperation('저장하지', () => {
          const next = dayPayload(day);
          const expected = previous === null ? null : dayPayload(previous);
          return inTransaction(db, () => {
            const stored = oneDay.get(day.date)?.payload ?? null;
            const current = stored === null ? null : dayPayload(JSON.parse(stored));
            if (next === current) return false;
            if (expected !== current) {
              throw new StoreError('미리 본 뒤 이 날짜의 장부가 바뀌었습니다. 파일을 다시 선택하고 바뀌는 내용을 확인해 주세요.');
            }
            upsert.run(day.date, next);
            addHistory.run(day.date, stored, next);
            return true;
          });
        }),
        close: () => db.close(),
      };
    } catch (error) {
      db.close();
      throw error;
    }
  });
}
