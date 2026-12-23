import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { previewFile } from './ledger.mjs';
import { StoreError } from './store.mjs';
import { InputError } from './wing.mjs';
import { replace } from './conflicts.mjs';
import { reportDate } from './lib/daily-reports.ts';

const scanDelay = 500;
const stableFor = 2000;
const retryDelay = 2000;
const maxRetries = 3;
const maxSize = 24_000_000n;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const readError = '파일을 읽지 못했습니다. 다운로드가 끝났는지 확인해 주세요.';

async function fileInfo(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export async function ensureFolder(folder, create) {
  const parents = [];
  let parent = dirname(folder);
  while (parent !== dirname(parent)) {
    parents.push(parent);
    parent = dirname(parent);
  }
  // Check each path component before reading through it. A link may point outside the inbox.
  for (const path of parents.reverse()) {
    if (!(await fileInfo(path))?.isDirectory()) throw new Error('Invalid inbox parent');
  }
  if (create && !(await fileInfo(folder))) {
    try {
      await mkdir(folder);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  if (!(await fileInfo(folder))?.isDirectory()) throw new Error('Invalid inbox directory');
}

function signature(info) {
  if (!info?.isFile()) return null;
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

async function readStable(path, expected, size) {
  const file = await open(path, readFlags);
  try {
    if (signature(await file.stat({ bigint: true })) !== expected) return null;
    // Limit the read to the observed size even if a writer appends while it is open.
    const bytes = Buffer.alloc(Number(size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    if (signature(await file.stat({ bigint: true })) !== expected) return null;
    return bytes;
  } finally {
    await file.close();
  }
}

const sourceFor = (name) => {
  if (name.startsWith('.') || name.startsWith('~$')) return null;
  const extension = extname(name).toLowerCase();
  if (extension === '.csv') return 'center';
  return extension === '.xlsx' ? 'report' : null;
};

function fileState(signature, now) {
  return { signature, stableSince: now, failures: 0, retryAt: 0, finished: false, error: null };
}

// Only the native daily keyword export has been verified against an original.
// A file name is a filter, not proof of a complete campaign selection.
export function reportName(name) {
  const parts=/^(A\d{8})_pa_daily_keyword_(\d{8})_(\d{8})(?: \(\d+\))?\.xlsx$/i.exec(name);
  if (!parts) return null;
  const iso=s=>s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6);
  const start=iso(parts[2]), end=iso(parts[3]);
  if (!reportDate(start)||!reportDate(end)||end<start) return null;
  return {vendor:parts[1].toUpperCase(),start,end};
}

export function startInbox({ folder, store, today, downloads=false, onlyFile=null, conflicts=null, now: clock=Date.now }) {
  const isLocalPath = typeof folder === 'string' && isAbsolute(folder)
    && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(folder));
  const path = isLocalPath ? resolve(folder) : folder;
  const validFolder = isLocalPath && dirname(path) !== path;
  const files = new Map();
  let lastSuccess = null;
  let lastReportDate = null;
  let folderError = validFolder ? null : '광고 받는 폴더를 이 PC의 전용 폴더로 지정해 주세요.';
  let duplicateError=null;
  let stopped = false;
  let active;
  let retrying;

  function fileError(state, name, message, retry = false) {
    if (retry) state.failures++;
    const exhausted = retry && state.failures > maxRetries;
    if (exhausted) message += ' 자동으로 세 번 다시 확인했습니다. 폴더 다시 확인을 눌러 주세요.';
    const label=downloads ? reportName(name)?.start+' 상품광고' : name;
    state.error = `${label} · ${message}`;
    state.finished = !retry || exhausted;
    state.retryAt = state.finished ? 0 : performance.now() + retryDelay;
  }

  async function importFile(name, state, source, size) {
    const file = join(path, name);
    try {
      if (size > maxSize) throw new InputError('광고 파일이 너무 큽니다. 기간을 나누어 다시 내려받아 주세요.');
      const bytes = await readStable(file, state.signature, size);
      if (stopped || !bytes || signature(await fileInfo(file)) !== state.signature) return;
      const settings = store.settings();
      const checkedOn = today();
      const expected = downloads && reportName(name);
      if(downloads && (!expected || expected.vendor!==settings.downloads?.vendor ||
          expected.start<settings.downloads.since || expected.start>=checkedOn)) return;
      const preview = await previewFile(bytes, source, settings, checkedOn,reportName(name)?.vendor,true);
      if(downloads && (preview.firstDate!==expected.start || preview.latestDate!==expected.end))
        throw new InputError('파일명과 실제 광고 날짜가 다릅니다. 직접 확인해 주세요.');
      if (signature(await fileInfo(file)) !== state.signature || stopped) return;
      if (store.settings().revision !== settings.revision) {
        fileError(state, name, '확인하는 동안 다른 창에서 장부를 바꿨습니다.', true);
        return;
      }

      if (preview.warnings.length) throw new InputError(preview.warnings.join(' '));
      // 어제 금액은 오전 8시 전까지 잠정이다. 잠정으로 넣은 값만 나중에 받은 값으로 바꾼다.
      const yesterday = new Date(Date.parse(checkedOn) - 86400_000).toISOString().slice(0, 10);
      const early = ({ date }) => date === yesterday && new Date(clock() + 9 * 3600_000).getUTCHours() < 8;
      const rows = preview.rows ?? [];
      if (conflicts) for (const row of rows) {
        if (early(row) && settings[source][row.date] === undefined) conflicts.early(source, row.date, row.amount);
      }
      if (!preview.unchanged) store.configure(settings.revision, preview.config);
      if (conflicts) for (const row of rows) {
        if (!early(row) && settings[source][row.date] === row.amount) conflicts.settle(source, row.date);
      }
      const different = preview.held.filter((row) => {
        if (!conflicts?.isEarly(source, row.date, row.stored)) return true;
        replace(store, { kind: source, date: row.date, seen: row.seen });
        if (early(row)) conflicts.early(source, row.date, row.seen);
        else conflicts.settle(source, row.date);
        return false;
      });
      // 이미 '기존 금액 유지'를 고른 날짜는 다시 묻지 않는다.
      const held = different.filter(({ date, stored, seen }) => !conflicts || conflicts.record(source, date, stored, seen));
      const heldDates = new Set(different.map(({ date }) => date));
      if (preview.latestDate && !heldDates.has(preview.latestDate)) {
        lastSuccess = checkedOn;
        if(!lastReportDate || preview.latestDate>lastReportDate) lastReportDate = preview.latestDate;
      }
      if (held.length) {
        fileError(state, name, held.map(({ date }) => date).join(', ')
          + ' 기존 광고비와 금액이 다릅니다. 나머지 날짜는 저장했습니다. 장부의 금액 대조 또는 직접 가져오기에서 확인해 주세요.');
        state.blockedRevision = store.settings().revision;
        return;
      }
      state.finished = true;
      state.error = null;
    } catch (error) {
      if (stopped || error.code === 'ENOENT') return;
      if (error instanceof InputError) fileError(state, name, error.message);
      else if (error instanceof StoreError) fileError(state, name, error.message, true);
      else fileError(state, name, readError, true);
    }
  }

  async function scan() {
    const rule=downloads && store.settings().downloads;
    if (downloads && !rule) {
      files.clear();
      folderError=duplicateError=lastSuccess=lastReportDate=null;
      return;
    }
    await ensureFolder(path,!downloads);
    if (stopped) return;
    const entries = await readdir(path, { withFileTypes: true });
    folderError = null;
    const downloading = new Set(entries.map(({ name }) => name.toLowerCase())
      .filter((name) => /\.(?:crdownload|part|download|tmp)$/.test(name))
      .map((name) => name.slice(0, name.lastIndexOf('.'))));
    let candidates;
    if (downloads) {
      const dates=new Map();
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const parsed=reportName(entry.name);
        if (!parsed || parsed.vendor!==rule.vendor || parsed.start!==parsed.end ||
            parsed.start<rule.since || parsed.start>=today()) continue;
        dates.set(parsed.start, dates.has(parsed.start)?null:entry.name);
      }
      const dup=[...dates].find(([,name])=>!name);
      duplicateError=dup ? dup[0]+' 보고서가 여러 개입니다. 사용할 파일을 직접 선택해 주세요.' : null;
      candidates=[...dates.values()].filter(name=>name && !downloading.has(name.toLowerCase())).sort();
    } else {
      candidates = entries.filter((entry) => (!onlyFile || entry.name===onlyFile) && entry.isFile() && sourceFor(entry.name)
        && !downloading.has(entry.name.toLowerCase())).map((entry) => entry.name).sort();
    }
    const present = new Set(candidates);
    for (const name of files.keys()) {
      if (!present.has(name)) files.delete(name);
    }

    for (const name of candidates) {
      if (stopped) return;
      const now = performance.now();
      let state = files.get(name);
      if (state?.metadataFailed && (state.finished || now < state.retryAt)) continue;
      let info;
      try {
        info = await fileInfo(join(path, name));
      } catch {
        if (!state) {
          state = fileState(null, now);
          files.set(name, state);
        }
        if (!state.finished) {
          state.metadataFailed = true;
          if (now >= state.retryAt) fileError(state, name, readError, true);
        }
        continue;
      }
      if (state?.metadataFailed) delete state.metadataFailed;
      const nextSignature = signature(info);
      if (!nextSignature) continue;
      if (state?.signature !== nextSignature) {
        files.set(name, fileState(nextSignature, now));
        continue;
      }
      if (state.finished) {
        if (state.blockedRevision === undefined) continue;
        try {
          if (state.blockedRevision === store.settings().revision) continue;
        } catch (error) {
          delete state.blockedRevision;
          fileError(state, name, error instanceof StoreError ? error.message : readError, true);
          continue;
        }
        state.finished = false;
        delete state.blockedRevision;
      }
      if (now - state.stableSince < stableFor || now < state.retryAt) continue;
      await importFile(name, state, sourceFor(name), info.size);
    }
  }

  function refresh() {
    if (!validFolder || stopped || active) return active;
    active = scan().catch((error) => {
      folderError = error instanceof StoreError ? error.message
        : downloads ? '기본 다운로드 폴더를 열지 못했습니다. 광고 파일을 직접 선택해 주세요.'
          : '광고 받는 폴더를 열지 못했습니다. 폴더 위치와 권한을 확인해 주세요.';
    }).finally(() => { active = undefined; });
    return active;
  }

  async function retryFailures() {
    await active;
    if (stopped) return;
    for (const state of files.values()) {
      if (!state.error) continue;
      state.failures = 0;
      state.retryAt = 0;
      state.finished = false;
      delete state.blockedRevision;
    }
    await refresh();
  }

  const timer = validFolder ? setInterval(refresh, downloads ? 3000 : scanDelay).unref() : null;
  if (validFolder) refresh();
  return {
    status: () => ({ folder: path, lastSuccess, lastReportDate, error: folderError ?? duplicateError ?? [...files.values()].find((state) => state.error)?.error ?? null }),
    retry: () => {
      retrying ??= retryFailures().finally(() => { retrying = undefined; });
      return retrying;
    },
    close: async () => {
      stopped = true;
      clearInterval(timer);
      await Promise.all([active, retrying]);
    },
  };
}
