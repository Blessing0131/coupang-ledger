// 장부 폴더의 파일을 한 묶음으로 다룬다. 한 번 읽은 보관 파일이 사라지면 조용히 넘어가지 않는다.
import {copyFileSync,existsSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {basename,join} from 'node:path';
import {openStore,StoreError} from './store.mjs';
import {conflictFile} from './conflicts.mjs';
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
export function backupAll({folder,file,store,historyFile}){
  const stamp=new Date().toISOString().replaceAll(/[:.]/g,'-');
  const target=join(folder,'백업','backup-v3-'+stamp+'-'+randomUUID().slice(0,8)),pending=target+'.pending';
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
