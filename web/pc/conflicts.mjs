// 자동으로 받은 금액이 저장된 금액과 다를 때 날짜별로 남기는 기록.
// 다음 날이 되어도 사라지지 않으며, 저장값이 바뀌거나 사용자가 고르면 풀린다.
import {existsSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {reportDate} from './lib/daily-reports.ts';
import {InputError} from './wing.mjs';
import {sameDay} from './store.mjs';

export const conflictFile='data-conflicts.json';
const kinds={wing:'WING 판매',center:'광고센터 광고비',report:'상품광고 광고비'};
const empty=()=>({version:1,open:[],kept:[],early:[]});
const key=r=>r.kind+'|'+r.date;

function read(folder){
  const path=join(folder,conflictFile);
  if(!existsSync(path))return empty();
  const data=JSON.parse(readFileSync(path,'utf8'));
  const valid=rows=>Array.isArray(rows)&&rows.every(r=>Object.hasOwn(kinds,r?.kind)&&reportDate(r.date));
  if(data?.version!==1||!valid(data.open)||!valid(data.kept)||!valid(data.early))
    throw new InputError('금액 대조 기록('+conflictFile+')을 확인해 주세요.');
  return data;
}
function write(folder,data){
  const path=join(folder,conflictFile),pending=path+'.'+randomUUID()+'.pending';
  try{
    writeFileSync(pending,JSON.stringify(data),{mode:0o600,flag:'wx'});
    renameSync(pending,path);
  }finally{rmSync(pending,{force:true});}
}
const same=(kind,a,b)=>kind==='wing'?sameDay(a,b):a===b;
const put=(rows,row)=>[...rows.filter(r=>key(r)!==key(row)),row];
const drop=(rows,row)=>rows.filter(r=>key(r)!==key(row));

export function current(store,history,{kind,date}){
  if(kind==='wing')return store.get(date)??history?.sales.find(s=>s.date===date)??null;
  return store.settings()[kind][date]??(kind==='center'?history?.center?.[date]:null)??null;
}
// 새 금액을 기존 금액 위에 저장한다. 이전 값은 장부 변경 이력에 남는다.
export function replace(store,{kind,date,seen}){
  if(kind==='wing')return store.save(seen,store.get(date));
  const config=store.settings();
  return store.configure(config.revision,{...config,[kind]:{...config[kind],[date]:seen}});
}

export function openConflicts(folder){
  return {
    // 사용자가 이미 '기존 금액 유지'를 고른 값이면 false
    record(kind,date,stored,seen){
      const data=read(folder);
      if(data.kept.some(r=>r.kind===kind&&r.date===date&&same(kind,r.seen,seen)&&same(kind,r.stored,stored)))return false;
      write(folder,{...data,open:put(data.open,{kind,date,stored,seen})});
      return true;
    },
    // 오전 8시 전에 자동으로 넣은 값은 하루가 끝난 직후의 잠정값이다.
    early(kind,date,value){const data=read(folder);write(folder,{...data,early:put(data.early,{kind,date,value})});},
    isEarly(kind,date,value){return read(folder).early.some(r=>r.kind===kind&&r.date===date&&same(kind,r.value,value));},
    settle(kind,date){
      const data=read(folder),row={kind,date};
      if([data.open,data.early].some(rows=>rows.some(r=>key(r)===key(row))))
        write(folder,{...data,open:drop(data.open,row),early:drop(data.early,row)});
    },
    choose(store,history,{kind,date,choice}){
      const data=read(folder),mine=r=>r.kind===kind&&r.date===date;
      const early=!data.open.some(mine)&&data.early.find(mine);
      const row=early?{kind,date,stored:early.value}:data.open.find(mine);
      if(!row||!(early?['keep']:['new','keep']).includes(choice))throw new InputError('대조할 금액을 다시 확인해 주세요.');
      if(!same(kind,current(store,history,row),row.stored))
        throw new InputError('그사이 저장된 금액이 바뀌었습니다. 다시 확인해 주세요.');
      if(choice==='new')replace(store,row);
      write(folder,{...data,open:drop(data.open,row),early:drop(data.early,row),
        kept:early?data.kept:choice==='keep'?put(data.kept,row):drop(data.kept,row)});
    }
  };
}

const amountOf=(kind,value)=>kind==='wing'?value?.amount??null:value;
// 저장값이 그대로인 것만 미해결이다. 파일을 다시 등록했거나 광고비를 직접 넣은 날은 풀린 것으로 본다.
// early: 새벽에 받은 뒤 다시 확인하지 못한 잠정값. PC를 끄고 며칠 지나도 확정하지 않는다.
export function unresolved(folder,store,history,manual=store.settings().manual){
  const data=read(folder),open=new Set(data.open.map(key));
  const early=data.early.filter(r=>!open.has(key(r))).map(r=>({kind:r.kind,date:r.date,stored:r.value,seen:null,early:true}));
  return [...data.open,...early].filter(r=>same(r.kind,current(store,history,r),r.stored)&&
    (r.kind==='wing'||manual?.[r.date]?.ad==null))
    .map(r=>({kind:r.kind,label:kinds[r.kind],date:r.date,stored:amountOf(r.kind,r.stored),seen:amountOf(r.kind,r.seen),
      ...(r.early&&{early:true})}))
    .sort((a,b)=>a.date.localeCompare(b.date)||a.kind.localeCompare(b.kind));
}
export function markConflicts(ledger,list){
  if(!list.length)return ledger;
  const pick=early=>new Set(list.filter(r=>!!r.early===early).map(r=>r.date));
  const open=pick(false),early=pick(true);
  return ledger.map(d=>open.has(d.date)||early.has(d.date)?
    {...d,...(open.has(d.date)&&{conflict:true}),...(early.has(d.date)&&{early:true})}:d);
}
