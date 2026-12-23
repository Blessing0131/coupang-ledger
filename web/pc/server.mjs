import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { openStore, sameDay, StoreError } from './store.mjs';
import { decodeWing, InputError, wingDay, mergeDay } from './wing.mjs';
import { reportDate } from './lib/daily-reports.ts';
import { adjust, applyManual, previewFile, priceDays, receiptStatus } from './ledger.mjs';
import { startInbox, reportName } from './inbox.mjs';
import { readHistory, historyView } from './history.mjs';
import { sellerUnitMargin } from './lib/option-margins.ts';
import { parseEnv } from 'node:util';
import {smartAction,smartDay,smartScope,smartSummary,smartView,smartCosts,smartUnits} from './smartstore.mjs';
import {startNaver} from './naver.mjs';
import { startYesterday } from './yesterday.mjs';
import { startOnlineSync } from './online-sync.mjs';
import { markConflicts, openConflicts, unresolved } from './conflicts.mjs';
import { attachOrders, orderReader, salesGaps } from './gaps.mjs';
import { applyRestore, autoBackup, backupAll, historySeen, inspectSet, listBackups, pendingRestore, readConfirmed,
  rememberHistory, requestRestore } from './ledger-files.mjs';

const host='127.0.0.1';
const assets=new Map([['/','text/html'],['/app.js','text/javascript'],['/naver-math.js','text/javascript'],['/style.css','text/css']].map(([path,type])=>
  [path,{type,body:readFileSync(new URL('./public'+(path==='/'?'/index.html':path),import.meta.url))}]));
for(const [file,type] of Object.entries({'index.html':'text/html','style.css':'text/css','main.mjs':'text/javascript','math.mjs':'text/javascript','channels.mjs':'text/javascript','channels.css':'text/css'})) {
  const source=new URL('../public/pc-ledger/'+file,import.meta.url);
  if(existsSync(source)) assets.set('/pc-ledger/'+file,{type,body:readFileSync(source)});
}
const mask=vendor=>vendor.slice(0,2)+'•••••'+vendor.slice(-2);

async function readBody(req,limit) {
  const chunks=[];
  let size=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    if (size>limit) {
      req.resume();
      throw new InputError('파일이 너무 큽니다. 하루 자료로 다시 받아 주세요.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// 다른 날에는 두 판매방식이 다 있는데 이날만 한 가지면, 저장한 뒤에도 알아볼 수 있게 표시한다.
function markOneChannel(ledger) {
  const channels=d=>new Set(d.items.filter(i=>i.channel).map(i=>i.channel));
  if(new Set(ledger.flatMap(d=>[...channels(d)])).size<2) return ledger;
  return ledger.map(d=>{
    const found=channels(d);
    if(found.size!==1||d.archived) return d;
    return {...d,oneChannel:[...found][0]};
  });
}

export function defaultPath() {
  const local=process.env.LOCALAPPDATA || join(homedir(),'AppData','Local');
  return join(local,'CoupangLedgerPC','daily.sqlite3');
}

export async function startLedger({file=defaultPath(),decode=decodeWing,demo=false,initialRates=null,historyFile=null,port=0,
  downloadsFolder=join(homedir(),'Downloads'), now=Date.now, naverFactory=null, autoBackups=!demo&&resolve(file)===resolve(defaultPath())}={}) {
  // 어떤 파일도 열기 전에 한다.
  const restored=demo?null:applyRestore(dirname(file),file);
  if(restored?.partial) throw new StoreError('백업을 되돌리다가 멈췄습니다. PC 장부 창을 모두 닫고 다시 열어 주세요.');
  const today=()=>new Date(now()+9*3600_000).toISOString().slice(0,10);
  let history=null, historyError=false;
  if(!demo && historyFile) {
    try {
      history=readHistory(historyFile);
      if(history) rememberHistory(dirname(historyFile),basename(historyFile));
      else if(historySeen(dirname(historyFile),basename(historyFile))) historyError='missing';
    } catch { historyError=true; }
  }
  // 개인별 월 확정액은 일별 원본과 분리해서 읽는다.
  let confirmedAds={}, confirmedError=false;
  if(history) {
    // 이 파일 하나가 깨졌다고 장부 전체를 못 열게 하지 않는다. 일별 광고비로 계산하고 알린다.
    try { confirmedAds=readConfirmed(join(dirname(historyFile),'confirmed-ads.json')); }
    catch { confirmedError=true; }
  }
  const store=openStore(file,{demo});
  const conflicts=demo?null:openConflicts(dirname(file));
  const readOrders=demo?null:orderReader(dirname(file));
  const inbox=demo?null:startInbox({folder:join(dirname(file),'광고받기'),store,today,conflicts});
  const downloads=demo?null:startInbox({folder:downloadsFolder,store,today,downloads:true,conflicts});
  const token=randomUUID();
  let online=null, yesterday=null, naver=null, naverTimer=null, backupTimer=null;
  let backupState=null;
  function dailyBackup() {
    try {
      autoBackup({folder:dirname(file),file,store,historyFile,today:today(),keep:!historyError&&!confirmedError});
      backupState={last:today(),error:null};
    } catch(e) {
      backupState={last:backupState?.last??null,error:e instanceof StoreError?e.message:'자동 백업을 만들지 못했습니다.'};
    }
  }
  if(autoBackups) {
    dailyBackup();
    backupTimer=setInterval(dailyBackup,3600_000).unref();
  }
  const state=()=>{
    const days=store.list(), config=store.settings();
    const rule=!demo && config.downloads;
    const view=history?historyView(history,days,config):{ledger:priceDays(days,config),expenses:config.expenses,rates:config.rates};
    let review=[], reviewError=false;
    if(!demo) try { review=unresolved(dirname(file),store,history,config.manual); } catch { reviewError=true; }
    // 오늘 아침 다시 확인할 어제 자료는 아직 사람이 할 일이 아니다.
    const yesterdayDate=new Date(now()-15*3600_000).toISOString().slice(0,10);
    const waiting=new Date(now()+9*3600_000).getUTCHours()<8;
    view.ledger=markOneChannel(markConflicts(applyManual(view.ledger,config.manual),review));
    let gaps=[], orders=null;
    if(readOrders) {
      const saved=readOrders();
      orders={savedAt:saved.savedAt,error:saved.error};
      view.ledger=attachOrders(view.ledger,saved.days,view.rates,today());
      gaps=salesGaps(view.ledger,review,now());
    }
    view.rates=view.rates.map(r=>({...r,sellerUnitMargin:sellerUnitMargin(r.unitMargin,r.parcel)}));
    view.expenses=view.expenses.map(entry=>{
      const match=e=>e.month===entry.month && e.category===entry.category;
      return config.expenses.some(match)?{...entry,edited:true,original:history?.expenses.find(match)?.amount}:entry;
    });
    return {token,naver:naver?.status(),yesterday:yesterday?.status(),today:today(),path:demo?'검산용 임시 메모리':file,demo,inbox:inbox?.status(),days,...view,historyError,confirmedError,review:review.filter(r=>!r.early||!waiting||r.date<yesterdayDate),reviewError,gaps,orders,
      backup:backupState,restored,confirmedAds,online:online?.status()??null,
      receipt:demo?null:receiptStatus(days,config,now()),
      downloads:{enabled:!!rule,masked:rule?mask(rule.vendor):null,since:rule?.since??null,
        error:rule?downloads.status().error:null},
      initialRates:!!initialRates && !demo && !view.rates.length,
      revision:config.revision};
  };
  const staged=new Map();
  function stage(data) {
    while(staged.size>=8) staged.delete(staged.keys().next().value);
    const id=randomUUID();
    staged.set(id,{...data,expires:Date.now()+15*60_000});
    return id;
  }
  let url;
  const server=createServer(async(req,res)=>{
    const send=(status,data,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'});
      res.end(Buffer.isBuffer(data)?data:JSON.stringify(data));
    };
    const deny=()=>send(403,{error:'PC 장부 창에서 다시 시도해 주세요.'});
    try {
      const h=req.headers;
      if ('http://'+h.host!==url || (h.origin && h.origin!==url) ||
        (h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site']))) return deny();
      const asset=assets.get(req.url.startsWith('/pc-ledger/')?req.url.split('?',1)[0]:req.url);
      if (req.method==='GET' && asset) return send(200,asset.body,asset.type);
      if (req.method==='GET' && req.url==='/api/state') return send(200,state());
      if (!demo && req.method==='GET' && req.url==='/api/backups') {
        const folder=dirname(file);
        let current=null;
        try { current=inspectSet(folder,file,historyFile??undefined); } catch { /* 지금 장부 일부를 못 읽어도 백업은 보여 준다 */ }
        return send(200,{current,backups:listBackups(folder,file),pending:pendingRestore(folder)});
      }
      if (online && req.method==='GET' && req.url==='/api/pc-ledger') {
        try { return send(200,await online.readRemote()); }
        catch { return send(503,{error:'온라인 반영 상태를 확인해 주세요.'}); }
      }
      if (req.method!=='POST') return send(404,{error:'없는 화면입니다.'});
      if (h.origin!==url || h['x-ledger-token']!==token) return deny();
      const mime=h['content-type']?.split(';')[0];
      if(!demo && mime==='application/json' && req.url==='/api/smart-view'){
        await readBody(req,1024);
        return send(200,{...smartView(dirname(file)),naver:naver?.status()});
      }
      if(!demo && mime==='application/json' && req.url==='/api/smart-costs'){
        const input=JSON.parse(await readBody(req,1024*1024));
        if(smartCosts(dirname(file),input))online?.changed();
        return send(200,smartView(dirname(file)));
      }
      if(!demo && mime==='application/json' && req.url==='/api/smart-units'){
        const input=JSON.parse(await readBody(req,1024*1024));
        if(smartUnits(dirname(file),input,today()))online?.changed();
        return send(200,smartView(dirname(file)));
      }
      if(naver && req.url==='/api/naver' && mime==='application/json'){
        const input=JSON.parse(await readBody(req,2048));
        await naver.run(input);
        return send(200,naver.status());
      }
      if (yesterday && req.url==='/api/yesterday' && mime==='application/json') {
        const {action,from,to}=JSON.parse(await readBody(req,1024));
        if(!['auto','begin','bind','retry','disable','all','range','gaps'].includes(action))return deny();
        void yesterday.run(action,{from,to});
        return send(200,state());
      }
      if (online && req.url==='/api/online-retry' && mime==='application/json') {
        await readBody(req,1024);
        return send(200,await online.retry(true));
      }
      if (online && req.url==='/api/online-overwrite' && mime==='application/json') {
        return send(200,await online.overwrite(JSON.parse(await readBody(req,1024)).confirm));
      }
      if (!demo && req.url==='/api/restore' && mime==='application/json') {
        requestRestore(dirname(file),file,JSON.parse(await readBody(req,1024)).name);
        return send(200,{pending:pendingRestore(dirname(file))});
      }
      if (!demo && req.url==='/api/conflict' && mime==='application/json') {
        conflicts.choose(store,history,JSON.parse(await readBody(req,1024)));
        online?.changed();
        return send(200,state());
      }
      if (!demo && req.url==='/api/retry' && mime==='application/json') {
        await readBody(req,1024);
        await Promise.all([inbox.retry(),downloads.retry()]);
        return send(200,state());
      }
      if (!demo && req.url==='/api/stop-downloads' && mime==='application/json') {
        const body=await readBody(req,1024);
        let revision;
        try { revision=JSON.parse(body.toString('utf8')).revision; }
        catch { throw new InputError('다시 열어 확인해 주세요.'); }
        store.configure(revision,{...store.settings(),downloads:null});
        await downloads.retry();
        return send(200,state());
      }
      if(!demo && mime==='application/json' && req.url==='/api/smart-list'){
        await readBody(req,1024);
        return send(200,{days:smartSummary(dirname(file))});
      }
      if(!demo && mime==='application/json' && req.url==='/api/smart-backup'){
        await readBody(req,1024);
        return send(200,smartAction(dirname(file),'backup'));
      }
      if(!demo && mime==='application/json' && req.url==='/api/smart-preview'){
        const {text,share}=JSON.parse(await readBody(req,3000000));
        const day=smartDay(text,today(),share);
        const previous=smartAction(dirname(file),'preview',day);
        const {scope,changed}=smartScope(dirname(file),day);
        const id=stage({smart:true,day,previous});
        return send(200,{id,date:day.date,count:day.items.length,quantity:day.quantity,amount:day.amount,
          prior:previous?.amount,scope,unchanged:!changed&&sameDay(day,previous)});
      }
      if (req.url==='/api/backup' && mime==='application/json') {
        await readBody(req,1024);
        return send(200,demo?{path:store.backup()}:backupAll({folder:dirname(file),file,store,historyFile}));
      }
      if (req.url==='/api/preview' && mime==='application/octet-stream') {
        const date=h['x-ledger-date'];
        if (!reportDate(date)||date>today()) throw new InputError('오늘까지의 판매일을 선택해 주세요.');
        const scope=h['x-ledger-scope']??'all';
        const imported=wingDay(await decode(await readBody(req,12_000_000)),date);
        const previous=store.get(date);
        const day=mergeDay(imported,previous,scope);
        const warnings=[];
        if(store.settings().manual?.[date]?.wing)
          warnings.push('직접 입력한 판매 마진이 우선합니다. 새 파일 기준으로 계산하려면 일별 마진 수정에서 자동 계산으로 돌려주세요.');
        if(!previous && history?.sales.some(d=>d.date===date)) {
          if(scope!=='all') throw new InputError('보관 자료와 섞이지 않도록 이날은 먼저 전체 판매방식 파일을 올려 주세요.');
          warnings.push('이 날짜의 보관 자료 대신 새 WING 파일을 표시합니다. 보관 원본은 그대로 남습니다.');
        }
        if (day.items.some(i=>i.cancelAmount===undefined||i.cancelQuantity===undefined))
          warnings.push('취소 상세가 없는 행은 순매출과 판매량만 표시합니다.');
        if (scope!=='all') warnings.push('선택한 판매방식만 교체합니다. 다른 방식은 기존 자료를 유지합니다.');
        else if (new Set(day.items.map(i=>i.channel)).size===1) {
          if(previous?.items.some(i=>i.channel!==day.items[0].channel))
            throw new InputError('다른 판매방식의 기존 자료가 있습니다. 파일에 해당하는 판매방식만 선택해 주세요.');
          warnings.push('한 가지 판매방식만 있습니다. 두 판매방식을 모두 조회한 파일인지 확인해 주세요.');
        }
        const id=stage({day,previous});
        const unchanged=sameDay(day,previous);
        return send(200,{id,day,previous,unchanged,warnings});
      }
      if (req.url==='/api/files' && mime==='application/octet-stream') {
        const body=await readBody(req,24_000_000);
        const source=h['x-ledger-source'];
        const first=source==='initial';
        const current=store.settings();
        if(first && (!initialRates || demo || current.rates.length))
          throw new InputError('처음에만 기존 지정 마진을 가져올 수 있습니다.');
        let vendor,name;
        if(source==='report') {
          try { name=reportName(decodeURIComponent(h['x-ledger-filename']??'')); } catch { name=null; }
        }
        const {config,...preview}=await previewFile(first?readFileSync(initialRates):body,
          first?'rates':source,current,today(),name?.vendor);
        if(first) preview.options=config.rates;
        if(source==='report' && !demo && !current.downloads) {
          if(name && name.start===preview.firstDate && name.end===preview.latestDate) {
            vendor=name.vendor;
            preview.eligibleDownloads=mask(vendor);
          }
        }
        return send(200,{id:stage({config,vendor}),...preview});
      }
      if (req.url==='/api/adjust' && mime==='application/json') {
        const body=await readBody(req,8192);
        let input;
        try { input=JSON.parse(body.toString('utf8')); }
        catch { throw new InputError('저장할 항목을 확인해 주세요.'); }
        if(input?.kind==='manual' && (input.date>today() ||
          (input.basis==='order'&&!history?.orders.some(d=>d.date===input.date))))
          throw new InputError('오늘까지의 날짜와 주문 자료가 있는지 확인해 주세요.');
        store.configure(input?.revision,adjust(store.settings(),input));
        online?.changed();
        return send(200,state());
      }
      if (req.url==='/api/save' && mime==='application/json') {
        const body=await readBody(req,1024);
        let id,enableDownloads;
        try { ({id,enableDownloads}=JSON.parse(body.toString('utf8'))); } catch { throw new InputError('미리보기를 다시 열어 주세요.'); }
        const entry=staged.get(id);
        staged.delete(id);
        if (!entry || entry.expires<Date.now()) throw new InputError('미리보기가 만료됐습니다. 파일을 다시 확인해 주세요.');
        if(enableDownloads===true) {
          if(!entry.vendor || demo) throw new InputError('원본 상품광고 파일로 업체와 날짜를 확인해 주세요.');
          entry.config.downloads={vendor:entry.vendor,since:receiptStatus([],entry.config,now()).date};
        }
        if(entry.smart){
          const changed=smartAction(dirname(file),'save',entry.day,entry.previous);
          if(changed)online?.changed();
          return send(200,{changed,days:smartSummary(dirname(file))});
        }
        if(entry.config) store.configure(entry.config.revision,entry.config);
        else store.save(entry.day,entry.previous);
        online?.changed();
        return send(200,state());
      }
      send(400,{error:'지원하지 않는 요청입니다.'});
    } catch(error) {
      if (error instanceof InputError) send(400,{error:error.message});
      else if (error instanceof StoreError) send(409,{error:error.message});
      else send(500,{error:'처리하지 못했습니다. 저장 상태를 확인한 후 다시 시도해 주세요.'});
    }
  });
  try {
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,host,ok);});
    url='http://'+host+':'+server.address().port;
  } catch(e){await Promise.all([inbox?.close(),downloads?.close()]);store.close();throw e;}
  if (!demo && history && resolve(file)===resolve(defaultPath()) &&
      resolve(historyFile)===resolve(dirname(file),'history.json')) {
    const folder=dirname(file);
    online=startOnlineSync({folder,envFile:join(folder,'.env'),
      credentialsFile:join(dirname(folder),'CoupangLedger','.env')});
  }
  if(naverFactory&&!demo&&resolve(file)!==resolve(defaultPath())){
    naver=naverFactory({folder:dirname(file),now,changed:()=>{}});
  }
  // Test instances use temporary files. Never start the installed collector there.
  if(process.platform==='win32' && !demo && !historyError && resolve(file)===resolve(defaultPath())){
    const folder=dirname(file);
    let vendor='';
    try{
      vendor=parseEnv(readFileSync(join(dirname(folder),'CoupangLedger','.env'),'utf8')).COUPANG_VENDOR_ID??'';
    }catch{ /* no configuration yet */ }
    naver=startNaver({folder,now,changed:()=>online?.changed()});
    // 창을 며칠씩 켜 두어도 조회가 이어지게 한다. 6시간 안의 중복 조회는 naver.mjs가 막는다.
    const auto=()=>{if(!naver.status().busy)void naver.run({action:'auto'}).catch(()=>{});};
    auto();
    naverTimer=setInterval(auto,3600_000).unref();
    yesterday=startYesterday({folder,vendor,store,history,now,changed:()=>online?.changed(),onCheck:()=>online?.changed(),
      gaps:()=>state().gaps});
  }
  return {url,close:async()=>{
    clearInterval(naverTimer);clearInterval(backupTimer);
    await naver?.close();
    await yesterday?.close();
    await online?.close();
    await new Promise(done=>server.close(done));
    await Promise.all([inbox?.close(),downloads?.close()]);
    staged.clear();store.close();
  }};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const december=process.argv.includes('--december-demo');
    const demo=december || process.argv.includes('--demo');
    const demoName=december?'december-demo.sqlite3':'november-demo.sqlite3';
    const file=demo?fileURLToPath(new URL('../../.venv/pc-ledger-dev/'+demoName,import.meta.url)):defaultPath();
    const rates=new URL('../../.venv/pc-ledger-dev/option-margins-2026.json',import.meta.url);
    const port=Number(process.argv.find(a=>a.startsWith('--port='))?.slice(7)??0);
    let app;
    if (!demo && port===49273 && process.argv.includes('--open') && process.platform==='win32') {
      const url='http://127.0.0.1:49273';
      try {
        const check=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1500)});
        if (check.ok && (await check.text()).includes('<title>쿠팡 장부 · PC</title>')) app={url};
      } catch { /* the local ledger may be stopped */ }
    }
    if (!app) app=await startLedger({file,demo,port,initialRates:existsSync(rates)?rates:null,historyFile:join(dirname(file),'history.json')});
    console.log('쿠팡 PC 장부를 열었습니다. 이 창을 닫으면 프로그램이 종료됩니다.');
    console.log(app.url);
    if (process.platform==='win32' && process.argv.includes('--open')) {
      const opener=spawn('explorer.exe',[app.url],{windowsHide:true,stdio:'ignore'});
      opener.on('error',()=>console.log('위 주소를 브라우저에서 열어 주세요.'));
      opener.unref();
    }
    if(app.close) process.once('SIGINT',()=>app.close());
  } catch (e) {
    console.error(e instanceof StoreError?e.message:'PC 장부를 열지 못했습니다. 저장 폴더와 권한을 확인해 주세요.');
    process.exitCode=1;
  }
}
