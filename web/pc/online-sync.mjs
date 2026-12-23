import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {saveLocal} from './browser-reports.mjs';
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {reportDate} from './lib/daily-reports.ts';
import {firstMonth,prepare,PrepareError} from './prepare-online.mjs';
import {smartDays} from './smartstore.mjs';

const bucket='pc-ledger-private';
// Stable object identity for the existing private, single-file signed URL.
const objectPath='/object/'+bucket+'/snapshots/ledger-2026.json';
const localError='PC 장부의 판매 자료와 월 확정액을 확인해 주세요.';
const settingsError='온라인 장부 연결 설정을 확인해 주세요.';
const readError='온라인 장부를 확인하지 못했습니다. 잠시 후 다시 시도합니다.';
const uploadError='온라인 반영을 확인하지 못했습니다. 잠시 후 다시 시도합니다.';

function validSnapshot(value) {
  const {rows,rates,expenses,pending=[],smart=[],tentative=[]}=value?.data??{};
  const confirmations=value?.confirmations;
  return Array.isArray(rows) && rows.length>0 && rows.every(d=>
    typeof d?.date==='string' && reportDate(d.date) && d.date>=firstMonth &&
    Number.isFinite(d.amount) && Number.isSafeInteger(d.quantity) && Array.isArray(d.items)) &&
    Array.isArray(smart) && smart.every(d=>reportDate(d?.date)&&Number.isSafeInteger(d.amount)&&Number.isSafeInteger(d.quantity)&&
      Object.entries(d).every(([k,v])=>['date','amount','quantity'].includes(k)||
        (['goods','fee','shipping','ad','extra'].includes(k)&&(v===null||(Number.isSafeInteger(v)&&v>=0)))||
        (['review','estimatedFee','stale','open'].includes(k)&&typeof v==='boolean'))) && new Set(smart.map(d=>d.date)).size===smart.length &&
    Array.isArray(tentative) && tentative.every(d=>reportDate(d?.date)&&Number.isSafeInteger(d.amount)&&
      Number.isSafeInteger(d.quantity)&&typeof d.partial==='boolean'&&Object.keys(d).length===4) &&
    new Set([...rows,...tentative].map(d=>d.date)).size===rows.length+tentative.length &&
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
export const maxBytes=3*1024*1024;
const envelope=100;
const sizeOf=value=>Buffer.byteLength(bodyOf(value))+envelope;

// 한도를 넘으면 가장 오래된 날부터 옵션별 줄을 빼고 하루 합계만 올린다. 최근 12개월과
// 마진이 비어 있는 날은 그대로 둔다. PC 원본은 바꾸지 않는다.
export function fitSnapshot(local,limit=maxBytes) {
  let size=sizeOf(local);
  if(size<=limit)return {local,size,trimmedTo:null};
  const rows=[...local.data.rows].sort((a,b)=>a.date.localeCompare(b.date));
  const last=rows.at(-1).date;
  const keep=new Date(Date.UTC(+last.slice(0,4),+last.slice(5,7)-12,1)).toISOString().slice(0,10);
  let trimmedTo=null;
  for(let i=0;i<rows.length&&size>limit&&rows[i].date<keep;i++) {
    const row=rows[i];
    if(!row.items.length||!Number.isFinite(row.margin))continue;
    const next={...row,items:[],trimmed:true,...(row.items.some(v=>v.channel==='seller'&&v.quantity)&&{sellerSales:true})};
    size-=Buffer.byteLength(JSON.stringify(row))-Buffer.byteLength(JSON.stringify(next));
    rows[i]=next;
    trimmedTo=row.date;
  }
  return {local:{...local,data:{...local.data,rows}},size,trimmedTo};
}

// 웹 자료와 PC 자료에서 서로 다른 날짜 수. 덮어쓰기 전에 사용자에게 보여 준다.
function differences(remote,local) {
  const index=({data,confirmations})=>new Map([
    ...['rows','smart','pending'].flatMap(k=>(data[k]??[]).map(r=>[k+r.date,JSON.stringify(r)])),
    ...data.expenses.map(r=>['expense'+r.month+r.category,String(r.amount)]),
    ...data.rates.map(r=>['rate'+r.id+r.from,JSON.stringify(r)]),
    ...confirmations.map(([m,v])=>['month'+m,String(v)])]);
  const a=index(remote),b=index(local);
  return [...new Set([...a.keys(),...b.keys()])].filter(k=>a.get(k)!==b.get(k)).length;
}

export function startOnlineSync({folder,envFile,credentialsFile,fetchImpl=globalThis.fetch,
  prepareImpl=prepare,intervalMs=60_000,timeoutMs=12_000}) {
  let state={state:'disabled',message:'온라인 자동 반영 꺼짐',updatedAt:null,checkedAt:null};
  let inFlight=null, previous=null, closed=false, unverified=null, choice=null, allowed=null;
  const stop=new AbortController();
  const status=()=>({...state,...(state.state==='error'&&choice&&{confirm:choice.id})});
  let done='비공개 저장소 반영 완료';
  function setStatus(next,message,updatedAt=state.updatedAt) {
    state={state:next,message,updatedAt,checkedAt:new Date().toISOString()};
  }
  async function sync(force) {
    let error=settingsError;
    choice=null;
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
      const {local,size,trimmedTo}=fitSnapshot(prepareImpl(folder));
      if (!validSnapshot(local)) throw new Error();
      const body=bodyOf(local);
      const percent=Math.floor(size/maxBytes*100);
      done='비공개 저장소 반영 완료'+(trimmedTo?' · 휴대폰에는 '+trimmedTo+'까지 하루 합계만 표시합니다(PC 원본은 그대로).':
        percent>=80?' · 휴대폰 자료가 한도의 '+percent+'%입니다. 한도를 넘으면 오래된 날은 하루 합계만 올립니다.':'');
      if (!force && previous?.body===body) {
        setStatus('synced',done);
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
        // 공유를 끈 날은 PC 장부에 남아 있다. 장부에서 아예 사라진 날은 유실로 보고 멈춘다.
        const shared=new Set((local.data.smart??[]).map(d=>d.date));
        const gone=(remote.data.smart??[]).filter(d=>!shared.has(d.date)).map(d=>d.date);
        if(gone.length){
          error='스마트스토어 장부를 읽지 못해 기존 웹 자료를 유지합니다.';
          const known=new Set(smartDays(folder).map(d=>d.date));
          const lost=gone.filter(date=>!known.has(date));
          if(lost.length){
            error='웹에 있는 스마트스토어 판매일('+lost[0]+(lost.length>1?' 외 '+(lost.length-1)+'일':'')+')이 PC 장부에 없어 기존 웹 자료를 유지합니다. 백업을 확인하세요.';
            throw Error();
          }
        }
        const dates=new Set(local.data.rows.map(d=>d.date));
        const months=new Map(local.confirmations);
        const lost=[...remote.data.rows.filter(d=>!dates.has(d.date)).map(d=>d.date+' 판매'),
          ...remote.confirmations.filter(([m])=>!months.has(m)).map(([m])=>m+' 확정 광고비')];
        if (lost.length) {
          error='온라인에 있는 판매일이나 확정 광고비가 PC 장부에서 빠져 전송을 중단했습니다. '+lost[0]+(lost.length>1?' 외 '+(lost.length-1)+'건':'');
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
        const unknown=prior?prior.project!==digest(base)||!remote||prior.digest!==digest(bodyOf(remote)):!!remote;
        if(unknown && !ownWrite){
          // 확인한 바로 그 저장본일 때만 한 번 바꾼다. 그사이 웹 자료가 바뀌면 다시 묻는다.
          const id=digest(base+(remote?.updatedAt??'')+(remote?bodyOf(remote):''));
          if(allowed!==id){
            choice={id};
            error=!remote?'전에 올린 웹 자료가 없습니다. 연결한 서버가 맞는지 확인하세요.':
              prior?'이 PC가 올리지 않은 다른 저장본이 웹에 있어 전송을 멈췄습니다. 서로 다른 항목 '+differences(remote,local)+'건을 대조하세요.':
              '이 PC에서 올린 기록이 없는데 웹에 다른 자료가 있어 전송을 멈췄습니다. 서로 다른 항목 '+differences(remote,local)+'건을 대조하세요.';
            throw Error();
          }
        }
        allowed=null;
        // Reject stale data if an edit arrived while the network was slow.
        error=localError;
        if (closed || bodyOf(fitSnapshot(prepareImpl(folder)).local)!==body) throw new Error();
        error=uploadError;
        const snapshot={version:1,updatedAt:new Date().toISOString(),...JSON.parse(body)};
        const payload=JSON.stringify(snapshot);
        if (Buffer.byteLength(payload)>maxBytes) {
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
      setStatus('synced',done,remote.updatedAt);
    } catch(e) {
      if (!closed) setStatus('error',e instanceof PrepareError?'전송하지 않았습니다. '+e.message:error);
    }
  }
  function retry(force=false) {
    if (closed) return Promise.resolve(status());
    if (!inFlight) inFlight=sync(force).then(status).finally(()=>{ inFlight=null; });
    return inFlight;
  }
  // 화면에서 확인한 저장본(id)만 이 PC 자료로 바꾼다.
  async function overwrite(id) {
    if(typeof id==='string'&&id&&id===choice?.id)allowed=id;
    await inFlight;
    return retry(true);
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
  return {status,retry,overwrite,changed,close,readRemote};
}
