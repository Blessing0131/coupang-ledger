import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {saveLocal} from './browser-reports.mjs';
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {reportDate} from './lib/daily-reports.ts';
import {firstMonth,prepare} from './prepare-online.mjs';

const bucket='pc-ledger-private';
// Stable object identity for the existing private, single-file signed URL.
const objectPath='/object/'+bucket+'/snapshots/ledger-2026.json';
const localError='PC 장부의 판매 자료와 월 확정액을 확인해 주세요.';
const settingsError='온라인 장부 연결 설정을 확인해 주세요.';
const readError='온라인 장부를 확인하지 못했습니다. 잠시 후 다시 시도합니다.';
const uploadError='온라인 반영을 확인하지 못했습니다. 잠시 후 다시 시도합니다.';

function validSnapshot(value) {
  const {rows,rates,expenses,pending=[],smart=[]}=value?.data??{};
  const confirmations=value?.confirmations;
  return Array.isArray(rows) && rows.length>0 && rows.every(d=>
    typeof d?.date==='string' && reportDate(d.date) && d.date>=firstMonth &&
    Number.isFinite(d.amount) && Number.isSafeInteger(d.quantity) && Array.isArray(d.items)) &&
    Array.isArray(smart) && smart.every(d=>reportDate(d?.date)&&Number.isSafeInteger(d.amount)&&Number.isSafeInteger(d.quantity)&&
      Object.entries(d).every(([k,v])=>['date','amount','quantity'].includes(k)||
        (['goods','fee','shipping','ad','extra'].includes(k)&&(v===null||(Number.isSafeInteger(v)&&v>=0)))||
        (['review','estimatedFee','stale'].includes(k)&&typeof v==='boolean'))) && new Set(smart.map(d=>d.date)).size===smart.length &&
    Array.isArray(pending) && pending.every(d=>
      typeof d?.date==='string' && reportDate(d.date) && d.date>=firstMonth &&
      (d.ad===null || (Number.isFinite(d.ad)&&d.ad>=0)) &&
      (d.margin===null || Number.isFinite(d.margin)) && (d.ad!==null || d.margin!==null)) &&
    new Set([...rows,...pending].map(d=>d.date)).size===rows.length+pending.length &&
    Array.isArray(rates) && Array.isArray(expenses) && Array.isArray(confirmations) &&
    confirmations.every(c=>Array.isArray(c) && c.length===2 && typeof c[0]==='string' &&
      reportDate(c[0]+'-01') && Number.isSafeInteger(c[1]) && c[1]>=0) &&
    new Map(confirmations).size===confirmations.length;
}

// A failed GET must never be mistaken for permission to replace an existing file.
// Storage may return a missing key as HTTP 400 with a 404 in the JSON body.
async function getSnapshot(request) {
  const response=await request(objectPath);
  const result=await response.json();
  if (!response.ok) {
    if ((response.status===404 || (response.status===400 && Number(result?.statusCode)===404)) &&
      (result?.code==='NoSuchKey' || result?.message==='Object not found')) return null;
    throw new Error();
  }
  if (result?.version!==1 || !validSnapshot(result) ||
      typeof result.updatedAt!=='string' || new Date(result.updatedAt).toISOString()!==result.updatedAt) {
    throw new Error();
  }
  return result;
}

const bodyOf=({data,confirmations})=>JSON.stringify({data,confirmations});

export function startOnlineSync({folder,envFile,credentialsFile,fetchImpl=globalThis.fetch,
  prepareImpl=prepare,intervalMs=60_000,timeoutMs=12_000}) {
  let state={state:'disabled',message:'온라인 자동 반영 꺼짐',updatedAt:null,checkedAt:null};
  let inFlight=null, previous=null, closed=false, unverified=null;
  const stop=new AbortController();
  const status=()=>({...state});
  function setStatus(next,message,updatedAt=state.updatedAt) {
    state={state:next,message,updatedAt,checkedAt:new Date().toISOString()};
  }
  async function sync(force) {
    let error=settingsError;
    try {
      let config={};
      if (envFile) {
        try { config=parseEnv(await readFile(envFile,'utf8')); }
        catch(e) { if(e.code!=='ENOENT') throw e; }
      }
      if (config.PC_LEDGER_SYNC!=='1') {
        previous=null;
        setStatus('disabled','온라인 자동 반영 꺼짐',null);
        return;
      }
      // The installed collector owns its credentials. Never copy or merge the
      // keys into the PC ledger's enable/disable flag file.
      const credentials=credentialsFile==null?config:parseEnv(await readFile(credentialsFile,'utf8'));
      const key=credentials.SUPABASE_SECRET_KEY;
      const match=/^(https:\/\/[a-z0-9]+\.supabase\.co)(?:\/rest\/v1)?\/?$/.exec(credentials.SUPABASE_URL);
      if (!match || !key || /\s/.test(key)) throw new Error();
      const base=match[1]+'/storage/v1';
      if (previous?.base!==base || previous?.key!==key) {
        previous=null;
        state.updatedAt=null;
      }
      if (closed) return;
      error=localError;
      const local=prepareImpl(folder);
      if (!validSnapshot(local)) throw new Error();
      const body=bodyOf(local);
      if (!force && previous?.body===body) {
        setStatus('synced','비공개 저장소 반영 완료');
        return;
      }
      // Discard the cached result before any write whose response might be lost.
      // On retry even a local rollback must be checked against the remote copy.
      previous=null;
      setStatus('checking','온라인 장부 확인 중');
      async function request(path,options={}) {
        if (closed) throw new Error();
        return fetchImpl(base+path,{...options,
          redirect:'error',cache:'no-store',
          signal:AbortSignal.any([stop.signal,AbortSignal.timeout(timeoutMs)]),
          headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),
            ...options.headers}});
      }
      error=readError;
      const info=await request('/bucket/'+bucket);
      if (!info.ok) throw new Error();
      const meta=await info.json();
      if (meta.id!==bucket || meta.public!==false) {
        error='장부 저장 공간이 비공개인지 확인해 주세요. 전송을 중단했습니다.';
        throw new Error();
      }
      let remote=await getSnapshot(request);
      if (remote) {
        if(remote.data.smart?.length && !existsSync(join(folder,'smartstore.sqlite3'))){
          error='스마트스토어 장부가 없어 기존 웹 자료를 유지합니다.';
          throw Error();
        }
        const dates=new Set(local.data.rows.map(d=>d.date));
        const months=new Map(local.confirmations);
        if (remote.data.rows.some(d=>!dates.has(d.date)) || remote.confirmations.some(([m])=>!months.has(m))) {
          error='온라인에 있는 판매일이나 확정 광고비가 PC 장부에서 빠져 전송을 중단했습니다.';
          throw new Error();
        }
      }
      const marker=join(folder,'last-sync.json');
      const digest=value=>createHash('sha256').update(value).digest('hex');
      let prior;
      try {prior=JSON.parse(await readFile(marker,'utf8'));}
      catch(e){if(e.code!=='ENOENT')throw e;}
      if (!remote || bodyOf(remote)!==body) {
        // Avoid replacing someone else's offline edits even when the date set is unchanged.
        const ownWrite=unverified?.base===base && unverified.updatedAt===remote?.updatedAt && unverified.body===body;
        if(prior && !ownWrite && (prior.project!==digest(base)||!remote||prior.digest!==digest(bodyOf(remote)))){
          error='다른 저장본이 발견되어 전송을 멈췄습니다. PC와 웹 자료를 먼저 대조하세요.';
          throw Error();
        }
        // Reject stale data if an edit arrived while the network was slow.
        error=localError;
        if (closed || bodyOf(prepareImpl(folder))!==body) throw new Error();
        error=uploadError;
        const snapshot={version:1,updatedAt:new Date().toISOString(),...JSON.parse(body)};
        const payload=JSON.stringify(snapshot);
        if (Buffer.byteLength(payload)>3*1024*1024) {
          error='조회 파일이 3 MiB를 초과해 전송을 중단했습니다. 기존 저장본은 유지됩니다.';
          throw new Error();
        }
        const saved=await request(objectPath,{method:'POST',headers:{
          'Content-Type':'application/json','Cache-Control':'max-age=0',
          'x-upsert':remote?'true':'false',
        },body:payload});
        if (!saved.ok) throw new Error();
        unverified={base,updatedAt:snapshot.updatedAt,body};
        await saved.text();
        remote=await getSnapshot(request);
        if (!remote || remote.updatedAt!==snapshot.updatedAt || bodyOf(remote)!==body) throw new Error();
      }
      await saveLocal(marker,{project:digest(base),digest:digest(body),updatedAt:remote.updatedAt});
      unverified=null;
      previous={base,key,body};
      setStatus('synced','비공개 저장소 반영 완료',remote.updatedAt);
    } catch {
      if (!closed) setStatus('error',error);
    }
  }
  function retry(force=false) {
    if (closed) return Promise.resolve(status());
    if (!inFlight) inFlight=sync(force).then(status).finally(()=>{ inFlight=null; });
    return inFlight;
  }
  // A local save must not wait for the network. Recheck after an earlier write finishes.
  function changed() {
    if (closed || state.state==='disabled') return;
    setStatus('pending','PC 저장 완료 · 온라인 반영 대기');
    if (inFlight) void inFlight.then(()=>retry());
    else void retry();
  }
  const timer=setInterval(retry,intervalMs);
  timer.unref();
  void retry();
  // This route always reads the verified cloud file. Never substitute local rows.
  async function readRemote() {
    if (closed || !previous || state.state!=='synced') throw new Error();
    const {base,key}=previous;
    const request=path=>fetchImpl(base+path,{redirect:'error',cache:'no-store',
      signal:AbortSignal.any([stop.signal,AbortSignal.timeout(timeoutMs)]),
      headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key})}});
    const snapshot=await getSnapshot(request);
    if(!snapshot || closed || previous?.body!==bodyOf(snapshot) || state.updatedAt!==snapshot.updatedAt) throw new Error();
    return snapshot;
  }
  async function close() {
    closed=true;
    clearInterval(timer);
    stop.abort();
    await inFlight;
    previous=null;
    setStatus('closed','온라인 자동 반영 종료');
  }
  return {status,retry,changed,close,readRemote};
}
