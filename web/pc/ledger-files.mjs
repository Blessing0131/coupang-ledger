// 장부 폴더의 파일을 한 묶음으로 다룬다. 한 번 읽은 보관 파일이 사라지면 조용히 넘어가지 않는다.
import {copyFileSync,existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {basename,join} from 'node:path';
import {openStore,StoreError} from './store.mjs';
import {conflictFile} from './conflicts.mjs';
import {readHistory} from './history.mjs';
import {reportDate} from './lib/daily-reports.ts';
import {InputError} from './wing.mjs';

const seenFile='history-seen.json';
export function historySeen(folder,name){
  try{return JSON.parse(readFileSync(join(folder,seenFile),'utf8')).name===name;}catch{return false;}
}
export function rememberHistory(folder,name){
  if(historySeen(folder,name))return;
  try{writeFileSync(join(folder,seenFile),JSON.stringify({name}),{mode:0o600});}catch{/* 다음 실행 때 다시 남긴다 */}
}

export function readConfirmed(path){
  if(!existsSync(path))return {};
  const saved=JSON.parse(readFileSync(path,'utf8'));
  if(!saved||typeof saved!=='object'||Array.isArray(saved))throw new InputError('월 광고비 확정액을 확인해 주세요.');
  for(const [month,amount] of Object.entries(saved))
    if(!reportDate(month+'-01')||!Number.isSafeInteger(amount)||amount<0)throw new InputError('월 광고비 확정액을 확인해 주세요.');
  return {...saved};
}

// 쿠팡·네이버 장부와 보관 파일을 같은 폴더에 함께 복사하고, 다 끝난 뒤에만 이름을 확정한다.
const stampOf=()=>new Date().toISOString().replaceAll(/[:.]/g,'-')+'-'+randomUUID().slice(0,8);
export function backupAll({folder,file,store,historyFile,name='backup-v3-'+stampOf()}){
  const target=join(folder,'백업',name),pending=target+'.'+randomUUID().slice(0,8)+'.pending';
  const copied=[];
  try{
    mkdirSync(pending,{recursive:true});
    const database=(name,make)=>{
      const path=make();
      try{copyFileSync(path,join(pending,name));}finally{rmSync(path,{force:true});}
      openStore(join(pending,name),{demo:true}).close();
      copied.push(name);
    };
    database(basename(file),()=>store.backup());
    const smart=join(folder,'smartstore.sqlite3');
    if(existsSync(smart))database('smartstore.sqlite3',()=>{
      const other=openStore(smart);
      try{return other.backup();}finally{other.close();}
    });
    const extras=[...(historyFile?[[historyFile,'history.json']]:[]),
      ...['confirmed-ads.json',conflictFile].map(name=>[join(folder,name),name])];
    for(const [path,name] of extras)if(existsSync(path)){
      copyFileSync(path,join(pending,name));
      if(!readFileSync(path).equals(readFileSync(join(pending,name))))throw new StoreError('백업한 파일이 원본과 다릅니다. 다시 시도해 주세요.');
      copied.push(name);
    }
    renameSync(pending,target);
  }catch(e){
    rmSync(pending,{recursive:true,force:true});
    if(e instanceof StoreError)throw e;
    throw new StoreError('장부를 백업하지 못했습니다. 저장 폴더의 권한과 남은 용량을 확인해 주세요.',{cause:e});
  }
  return {path:target,files:copied};
}

const backupName=/^(?:backup-v3-|before-restore-)[0-9A-Za-z-]{1,80}$|^auto-\d{4}-\d{2}-\d{2}$/;
const autoName=/^auto-(\d{4}-\d{2}-\d{2})$/;
const kindOf=name=>name.startsWith('auto-')?'자동':name.startsWith('before-restore-')?'복원 직전':'직접';

function totals(path){
  if(!existsSync(path))return null;
  const db=openStore(path,{demo:true});
  try{
    const days=db.list();
    return {days:days.length,amount:days.reduce((sum,d)=>sum+d.amount,0),last:days.at(-1)?.date??null};
  }finally{db.close();}
}
// 백업 폴더 하나를 끝까지 읽어 본다. 하나라도 읽지 못하면 복원 대상으로 쓰지 않는다.
export function inspectSet(folder,file,historyPath=join(folder,'history.json')){
  const cp=totals(join(folder,basename(file)));
  if(!cp)throw new StoreError('백업에 쿠팡 장부가 없습니다.');
  const history=readHistory(historyPath);
  const confirmed=Object.keys(readConfirmed(join(folder,'confirmed-ads.json'))).length;
  if(existsSync(join(folder,conflictFile)))JSON.parse(readFileSync(join(folder,conflictFile),'utf8'));
  return {cp,naver:totals(join(folder,'smartstore.sqlite3')),archived:history?.sales.length??0,confirmed};
}
export function listBackups(folder,file){
  const root=join(folder,'백업');
  if(!existsSync(root))return [];
  return readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&backupName.test(e.name)).map(({name})=>{
    const row={name,kind:kindOf(name),savedAt:statSync(join(root,name)).mtimeMs};
    try{return {...row,...inspectSet(join(root,name),file)};}catch{return {...row,broken:true};}
  }).sort((a,b)=>b.savedAt-a.savedAt);
}

// 하루 한 번. 최근 14일과 최근 12개월의 매달 첫 백업을 남긴다. 직접 만든 백업은 지우지 않는다.
export function autoBackup({folder,file,store,historyFile,today,keep=true}){
  const name='auto-'+today,root=join(folder,'백업');
  if(existsSync(join(root,name)))return null;
  const autos=()=>existsSync(root)?readdirSync(root).filter(n=>autoName.test(n)&&n<=name).sort():[];
  const last=autos().at(-1);
  const result=backupAll({folder,file,store,historyFile,name});
  // 판매일이 줄었거나 못 읽은 파일이 있으면 자료를 잃었을 수 있다. 그때는 옛 백업을 하나도 지우지 않는다.
  let shrunk=!keep;
  if(last&&!shrunk)try{
    const [a,b]=[last,name].map(n=>inspectSet(join(root,n),file));
    shrunk=b.cp.days<a.cp.days||(b.naver?.days??0)<(a.naver?.days??0)||b.archived<a.archived||b.confirmed<a.confirmed;
  }catch{shrunk=true;}
  if(!shrunk){
    const names=autos(),monthly=new Map();
    for(const n of names)if(!monthly.has(n.slice(0,12)))monthly.set(n.slice(0,12),n);
    const stay=new Set([...names.slice(-14),...[...monthly.values()].slice(-12)]);
    for(const n of names)if(!stay.has(n))rmSync(join(root,n),{recursive:true,force:true});
  }
  return result;
}

// 복원은 장부를 닫았다 여는 순간, 아무 파일도 열기 전에 한다. 백업에 없는 파일은 지금 것을 그대로 둔다.
const restoreFile='restore-pending.json';
const members=file=>[basename(file),'smartstore.sqlite3','history.json','confirmed-ads.json',conflictFile];
export function pendingRestore(folder){
  const path=join(folder,restoreFile);
  if(!existsSync(path))return null;
  try{
    const {name}=JSON.parse(readFileSync(path,'utf8'));
    return backupName.test(name)?name:null;
  }catch{return null;}
}
export function requestRestore(folder,file,name){
  if(name===null){rmSync(join(folder,restoreFile),{force:true});return;}
  if(typeof name!=='string'||!backupName.test(name)||!existsSync(join(folder,'백업',name)))throw new InputError('복원할 백업을 다시 고르세요.');
  try{inspectSet(join(folder,'백업',name),file);}
  catch(e){throw new InputError('이 백업은 끝까지 읽을 수 없어 복원에 쓸 수 없습니다. 다른 백업을 고르세요.',{cause:e});}
  const path=join(folder,restoreFile),pending=path+'.'+randomUUID()+'.pending';
  try{writeFileSync(pending,JSON.stringify({name}),{mode:0o600,flag:'wx'});renameSync(pending,path);}
  finally{rmSync(pending,{force:true});}
}
export function applyRestore(folder,file){
  const marker=join(folder,restoreFile);
  if(!existsSync(marker))return null;
  const name=pendingRestore(folder),safety='before-restore-'+stampOf();
  const temps=[];
  let moved=false;
  try{
    if(!name)throw new StoreError('복원할 백업 이름을 읽을 수 없습니다.');
    const source=join(folder,'백업',name),kept=join(folder,'백업',safety);
    inspectSet(source,file);
    // 지금 장부가 깨져 있을 수도 있으므로 열지 않고 파일 그대로 남긴다.
    mkdirSync(kept,{recursive:true});
    const names=members(file);
    for(const n of [...names,...[names[0],names[1]].map(n=>n+'-journal')])
      if(existsSync(join(folder,n)))copyFileSync(join(folder,n),join(kept,n));
    const plan=names.filter(n=>existsSync(join(source,n))).map(n=>{
      const temp=join(folder,n+'.'+randomUUID()+'.pending');
      temps.push(temp);
      copyFileSync(join(source,n),temp);
      if(!readFileSync(temp).equals(readFileSync(join(source,n))))throw new StoreError('백업을 끝까지 복사하지 못했습니다.');
      return [temp,join(folder,n)];
    });
    for(const [temp,target] of plan){
      // 옛 장부의 되돌리기 기록이 새 장부에 섞이지 않게 먼저 치운다.
      if(target.endsWith('.sqlite3'))rmSync(target+'-journal',{force:true});
      renameSync(temp,target);
      moved=true;
    }
    rmSync(marker,{force:true});
    return {name,safety,ok:true};
  }catch{
    for(const temp of temps)rmSync(temp,{force:true});
    // 하나도 바꾸지 못했으면 요청을 지우고 지금 장부를 연다. 바꾸다 멈췄으면 다음에 처음부터 다시 한다.
    if(!moved)rmSync(marker,{force:true});
    return {name,safety,ok:false,partial:moved};
  }
}
