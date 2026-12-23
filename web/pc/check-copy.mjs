// 새 버전으로 바꾸기 전에, 실제 장부의 복사본을 새 코드로 열어 월 합계를 확인한다.
// 원본은 읽기만 한다. 키·로그인·온라인 설정은 복사하지 않으므로 쿠팡·네이버·웹에 접속하지 않는다.
// 상품명은 출력하지 않는다. 사용: node --no-warnings pc/check-copy.mjs [장부 폴더] [--open]
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultPath,startLedger} from './server.mjs';
import {ordersPath} from './gaps.mjs';
import {monthTotals,previousCosts} from '../public/pc-ledger/math.mjs';

const files=['daily.sqlite3','smartstore.sqlite3','history.json','confirmed-ads.json','data-conflicts.json'];

export function copyLedger(source){
  if(!existsSync(join(source,'daily.sqlite3')))throw Error('장부 폴더에서 daily.sqlite3를 찾지 못했습니다. '+source);
  for(const name of ['daily.sqlite3','smartstore.sqlite3'])for(const tail of ['-journal','-wal'])
    if(existsSync(join(source,name+tail)))throw Error('PC 장부가 열려 있거나 저장하다 멈췄습니다. PC 장부를 닫고 다시 실행하세요.');
  const base=mkdtempSync(join(tmpdir(),'ledger-copy-')),folder=join(base,'CoupangLedgerPC'),downloads=join(base,'downloads');
  mkdirSync(folder);mkdirSync(downloads);
  for(const name of files)if(existsSync(join(source,name)))copyFileSync(join(source,name),join(folder,name));
  if(existsSync(ordersPath(source))){
    mkdirSync(dirname(ordersPath(folder)));
    copyFileSync(ordersPath(source),ordersPath(folder));
  }
  return {base,folder,downloads};
}

export function summarize(state){
  const months=[...new Set(state.ledger.filter(d=>Number.isFinite(d.amount)).map(d=>d.date.slice(0,7)))].sort();
  return months.map(month=>{
    const days=state.ledger.filter(d=>d.date.startsWith(month))
      .map(d=>({...d,ad:d.manualAd??d.center??d.report??d.archiveAd??null}));
    const sales=days.filter(d=>Number.isFinite(d.amount));
    const sum=(rows,key)=>rows.reduce((total,d)=>total+(Number.isFinite(d[key])?d[key]:0),0);
    const t=monthTotals(month,days,state.expenses.filter(e=>e.month===month),state.today,
      previousCosts(month,state.expenses),state.confirmedAds?.[month]);
    return {'월':month,'판매일':sales.length,'순판매량':sum(sales,'quantity'),'순매출':sum(sales,'amount'),
      '판매 마진':t.knownMargin,'광고비':t.ad,'월 비용':t.cost,'월 예상 마진':t.estimate,'확인할 것':t.warnings.length};
  });
}

export async function checkCopy(source,{keep=false}={}){
  const copy=copyLedger(source);
  const app=await startLedger({file:join(copy.folder,'daily.sqlite3'),historyFile:join(copy.folder,'history.json'),
    downloadsFolder:copy.downloads,autoBackups:false});
  const close=async()=>{await app.close();rmSync(copy.base,{recursive:true,force:true});};
  try{
    const response=await fetch(app.url+'/api/state');
    if(!response.ok)throw Error('복사본을 새 버전으로 열지 못했습니다.');
    const state=await response.json();
    const result={months:summarize(state),
      notices:{'보관 파일 문제':state.historyError||'없음','확정 광고비 파일 문제':state.confirmedError?'있음':'없음',
        '금액 대조 필요':state.review.length,'판매 자료가 빠진 날':state.gaps.map(g=>g.date).join(', ')||'없음'},
      url:app.url,close};
    if(!keep)await close();
    return result;
  }catch(e){await close();throw e;}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2),open=args.includes('--open');
    const result=await checkCopy(args.find(a=>!a.startsWith('--'))??dirname(defaultPath()),{keep:open});
    console.table(result.months);
    console.table(result.notices);
    if(open){
      console.log('복사본 화면 '+result.url+' · 여기서 고친 내용은 원본에 남지 않습니다. 끝내려면 Ctrl+C');
      process.once('SIGINT',()=>result.close().then(()=>process.exit(0)));
    }
  }catch(e){console.error('확인 중단 · '+e.message);process.exitCode=1;}
}
