// Local trial only. Never write to the seller's working ledger or watch Downloads.
import { mkdtemp, mkdir, readFile, writeFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseAds } from './ads.mjs';
import { openStore } from './store.mjs';
import { startInbox } from './inbox.mjs';
import { receiptStatus } from './ledger.mjs';

const dateKST = ms => new Date(ms+9*3600_000).toISOString().slice(0,10);
const day = 86400_000;

export async function verifyChart(bytes, {now, start, total, yesterday}) {
  const today=dateKST(now);
  const last=dateKST(now-day);
  const rows=await parseAds(bytes,'center',today);
  // An independent daily reading protects against selecting the wrong metric.
  if (rows.length<2 || rows.length>31 || rows[0].date!==start || rows.at(-1).date!==last ||
      rows.some(({date},i)=>date!==dateKST(now-(rows.length-i)*day)))
    throw new Error('어제까지 연속된 2~31일의 날짜별 자료와 화면의 시작일을 확인해 주세요.');
  if (rows.reduce((s,r)=>s+r.amount,0)!==total || rows.at(-1).amount!==yesterday)
    throw new Error('집행 광고비의 기간 합계 또는 어제 금액이 화면과 다릅니다.');
  return {date:last,amount:yesterday,days:rows,start,total,count:rows.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}

async function trial(path, start, total, yesterday) {
  const now=Date.now();
  if (new Date(now+9*3600_000).getUTCHours()<8) throw new Error('오전 8시 이후 확인하세요.');
  const info=await lstat(path);
  if (!info.isFile() || info.size>24000000 || dateKST(info.mtimeMs)!==dateKST(now) || info.mtimeMs>now)
    throw new Error('오늘 내려받은 원본 CSV를 선택하세요.');
  const bytes=await readFile(path);
  const checked=await verifyChart(bytes,{now,start,total,yesterday});
  const root=fileURLToPath(new URL('../../.venv/pc-ledger-dev/receipts/',import.meta.url));
  await mkdir(root,{recursive:true});
  const dir=await mkdtemp(join(root,checked.date+'-'));
  const folder=join(dir,'광고받기');
  const db=join(dir,'trial.sqlite3');
  await mkdir(folder);
  const file=join(folder,checked.date+'.csv');
  await writeFile(file,'날짜,집행 광고비(원)\r\n'+checked.date+','+checked.amount+'\r\n',{flag:'wx'});
  for (let i=0;i<2;i++) {
    const store=openStore(db);
    const inbox=startInbox({folder,store,today:()=>dateKST(now)});
    try {
      for (let n=0;n<40 && !inbox.status().lastSuccess && !inbox.status().error;n++) await delay(250);
      const config=store.settings();
      const receipt=receiptStatus([],config,now);
      if (inbox.status().error || !inbox.status().lastSuccess || config.revision!==1 ||
          Object.keys(config.center).length!==1 || receipt.center!==checked.amount || receipt.date!==checked.date)
        throw new Error(inbox.status().error || '광고비 자동 반영과 재시작 결과를 확인해 주세요.');
    } finally { await inbox.close(); store.close(); }
  }
  const {days:unused,...summary}=checked;
  const result={...summary,verifiedAt:new Date(now).toISOString(),restart:true};
  await writeFile(join(dir,'verified.json'),JSON.stringify(result,null,2),{flag:'wx'});
  console.log(result,file);
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [path,start,total,yesterday]=process.argv.slice(2);
  if (!path || !/^\d+$/.test(total??'') || !/^\d+$/.test(yesterday??'')) {
    throw new Error('CSV 경로, 시작일, 집행 광고비 합계, 어제 집행 광고비를 순서대로 입력하세요.');
  }
  await trial(path,start,Number(total),Number(yesterday));
}
