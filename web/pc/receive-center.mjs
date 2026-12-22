// Run after reading the seller and the two amounts on the Ads Center screen.
// No network, browser credentials, or access to the legacy collector database.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureFolder, reportName, startInbox } from './inbox.mjs';
import { verifyChart } from './verify-receipt.mjs';
import { previewFile } from './ledger.mjs';
import { openStore } from './store.mjs';

const kst = ms => new Date(ms+9*3600000).toISOString().slice(0,10);
async function regular(path) {
  const info=await lstat(path).catch(e=>{ if(e.code!=='ENOENT') throw e; });
  if (info && !info.isFile()) throw new Error('일반 파일만 사용할 수 있습니다.');
  return info;
}

export async function receiveCenter({downloads,root,name,vendor,start,total,yesterday,now=Date.now()}) {
  if (!/^chart(?: \(\d+\))?\.csv$/i.test(name) || !/^A\d{8}$/.test(vendor))
    throw new Error('그래프 원본 파일명과 광고센터의 업체 코드를 확인하세요.');
  await ensureFolder(downloads,false);
  const vendors=new Set((await readdir(downloads,{withFileTypes:true}))
    .filter(e=>e.isFile()).map(e=>reportName(e.name)?.vendor).filter(Boolean));
  if(vendors.size!==1 || !vendors.has(vendor)) throw new Error('기존 보고서의 업체를 확인할 수 없거나 광고센터 업체와 다릅니다.');
  const path=join(downloads,name);
  const info=await regular(path);
  const today=kst(now);
  if(!info || info.size>24000000 || kst(info.mtimeMs)!==today || info.mtimeMs>now ||
      new Date(now+9*3600000).getUTCHours()<8) throw new Error('오전 8시 이후 오늘 받은 원본을 확인하세요.');
  const bytes=await readFile(path);
  const checked=await verifyChart(bytes,{now,start,total,yesterday});
  await ensureFolder(root,true);
  const folder=join(root,'광고받기');
  await ensureFolder(folder,true);
  const db=join(root,'daily.sqlite3');
  await regular(db);
  const store=openStore(db);
  let worker;
  try {
    const settings=store.settings();
    const preview=await previewFile(bytes,'center',settings,today,vendor);
    if(preview.warnings.length) throw new Error('기존 광고비와 달라 자동 반영을 보류했습니다.');
    const selected=Object.entries(preview.config.center).filter(([date])=>date>=start && date<=checked.date);
    const missing=selected.filter(([date])=>settings.center[date]===undefined);
    if(!missing.length) return {...checked,added:0};
    // Each dated download has a stable destination. Never replace another receipt.
    const onlyFile='center-'+start+'_'+checked.date+'.csv';
    const dest=join(folder,onlyFile);
    const daily=Buffer.from('날짜,집행 광고비(원)\r\n'+selected.sort().map(row=>row.join(',')).join('\r\n')+'\r\n');
    if(await regular(dest)) {
      if(!(await readFile(dest)).equals(daily)) throw new Error('같은 기간의 보관 파일이 다릅니다. 직접 확인하세요.');
    } else await writeFile(dest,daily,{flag:'wx'});
    worker=startInbox({folder,store,today:()=>today,onlyFile});
    for(let n=0;n<60 && !worker.status().lastSuccess && !worker.status().error;n++) await delay(200);
    if(worker.status().error || !worker.status().lastSuccess)
      throw new Error(worker.status().error || '광고받기 폴더에 저장했지만 장부 반영을 확인하지 못했습니다.');
    await worker.close();
    worker=null;
    const saved=openStore(db,{demo:true});
    try {
      const center=saved.settings().center;
      if(selected.some(([date,value])=>center[date]!==value)) throw new Error('장부 재조회 금액을 확인하세요.');
    } finally {saved.close();}
    return {...checked,added:missing.length};
  } finally {await worker?.close();store.close();}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [name,vendor,start,total,yesterday]=process.argv.slice(2);
  if(process.platform!=='win32' || !/^\d+$/.test(total??'') || !/^\d+$/.test(yesterday??''))
    throw new Error('Windows에서 파일명, 업체 코드, 시작일, 기간 합계와 어제 집행액을 입력하세요.');
  const result=await receiveCenter({downloads:join(homedir(),'Downloads'),
    root:join(homedir(),'AppData','Local','CoupangLedgerPC'),name,vendor,start,
    total:Number(total),yesterday:Number(yesterday)});
  console.log(JSON.stringify(result));
}
