import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {readFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {reportBrowser,saveLocal} from './browser-reports.mjs';
import {verifyChart} from './verify-receipt.mjs';
import {InputError,decodeWing,wingDay} from './wing.mjs';
import {sameDay} from './store.mjs';
import {openConflicts,replace} from './conflicts.mjs';

import {reportDate} from './lib/daily-reports.ts';

export function apiRefresh(args=['--pc-refresh']){
  const packaged=fileURLToPath(new URL('../../collector/CoupangLedger.exe',import.meta.url));
  const exe=existsSync(packaged)?packaged:fileURLToPath(new URL('../../collector/dist/CoupangLedger.exe',import.meta.url));
  return new Promise(resolve=>{
    const child=spawn(exe,args,{windowsHide:true,stdio:'ignore',shell:false});
    child.once('error',()=>resolve(16));
    child.once('exit',code=>resolve(code??13));
  });
}

const apiMessages={
  0:'어제 구간 조회 완료',10:'최근 조회 확인 · 중복 호출 생략',11:'수집기 실제 모드와 연결 설정 확인',
  12:'일부 자료 또는 어제 구간 미확인',13:'수집 실패 · 수집기 확인',14:'PC 저장 후 서버 전송 실패',
  15:'기존 수집기에서 작업 중',16:'새 수집기 실행 파일 연결 필요',
  17:'어제까지 최대 31일을 지정하세요',18:'직전 수집 후 10분 이내 · API 중복 요청 생략'
};
const pastLimit=5;
const dateAt=ms=>new Date(ms+32400000).toISOString().slice(0,10);
// 저장값과 다른 자료는 덮어쓰지 않고 대조 목록에 남긴다. 단, 오전 8시 전에 이 기능이
// 자동으로 넣은 잠정값은 8시 이후 확인한 값으로 바꾼다.
function compare(kind,day,prior,seen,equal,store,ledger,ready){
  const field=kind==='wing'?'wing':'center';
  if(equal){if(ready)ledger?.settle(field,day);return false;}
  if(ledger?.isEarly(field,day,prior)){
    replace(store,{kind:field,date:day,seen});
    if(ready)ledger.settle(field,day);
    else ledger.early(field,day,seen);
    return true;
  }
  if(ledger&&!ledger.record(field,day,prior,seen))return false;
  throw Error('conflict');
}
// 광고센터 파일에 함께 들어 있는 지난 날짜도 쓴다. 화면의 기간 합계와 맞은 파일만 여기로 온다.
// 광고비가 전혀 없던 날은 채우고, 새벽 잠정값은 바꾸고, 그 밖에 다른 금액은 대조 목록에 남긴다.
function reviewWeek(days,store,history,ledger){
  const settings=store.settings(),center={...settings.center},settled=[];
  let changed=false;
  for(const {date,amount} of days){
    const prior=center[date]??history?.center?.[date];
    if(prior==null){
      if(settings.report[date]!=null||history?.archiveAds?.[date]!=null)continue;
      center[date]=amount;changed=true;
    }else if(prior===amount)settled.push(date);
    else if(ledger?.isEarly('center',date,prior)){center[date]=amount;settled.push(date);changed=true;}
    else if(ledger?.record('center',date,prior,amount))changed=true;
  }
  store.configure(settings.revision,{...settings,center});
  for(const date of settled)ledger?.settle('center',date);
  return changed;
}
export async function acceptReport(kind,report,day,now,store,history,decode=decodeWing,ledger=null){
  // 어제보다 앞선 날은 이미 하루가 지났으므로 새벽에 받아도 잠정이 아니다.
  const ready=new Date(now+32400000).getUTCHours()>=8||day<dateAt(now-86400000);
  if(kind==='wing'){
    const rows=await decode(report.bytes);
    // A filename or a date picked by the app is not independent evidence of the sales day.
    const dated=rows[0]?.some(h=>/^(판매일자?|조회일|날짜|일자|date)$/i.test(String(h).trim()));
    if(!dated && report.evidence?.day!==day)throw Error('undated');
    const data=wingDay(rows,day);
    // 화면의 '옵션 목록 (총 N)'과 파일의 옵션 수가 같아야 그 화면에서 받은 파일이다.
    if(!dated && report.evidence.options!==data.items.length)throw Error('mismatch');
    const prior=store.get(day)??history?.sales.find(s=>s.date===day);
    // 보관 파일의 판매일은 열이 달라 합계로만 비교한다.
    const equal=prior&&(sameDay(prior,data)||(!store.get(day)&&prior.amount===data.amount&&prior.quantity===data.quantity));
    if(prior)return compare(kind,day,prior,data,equal,store,ledger,ready);
    // 저장하다 멈춰도 잠정 표시가 빠지지 않게 표시를 먼저 남긴다.
    if(!ready)ledger?.early('wing',day,data);
    return store.save(data,null);
  }
  const check=await verifyChart(report.bytes,{now,start:report.start,total:report.total,yesterday:report.yesterday});
  if(check.date!==day)throw Error('date');
  const older=reviewWeek(check.days.filter(d=>d.date<day),store,history,ledger);
  const settings=store.settings();
  const prior=settings.center[day]??history?.center?.[day];
  if(prior!=null)return compare(kind,day,prior,check.amount,prior===check.amount,store,ledger,ready)||older;
  if(!ready)ledger?.early('center',day,check.amount);
  return store.configure(settings.revision,{...settings,center:{...settings.center,[day]:check.amount}});
}

export function startYesterday({folder,vendor,store,history,now=Date.now,api=apiRefresh,
  browser=reportBrowser(folder,vendor,undefined,now),decode,changed=()=>{},onCheck=()=>{},
  gaps=()=>[],pause=()=>new Promise(done=>setTimeout(done,4000))}){
  const file=join(folder,'yesterday-check.json'),conflicts=openConflicts(folder);
  const pastFile=join(folder,'past-check.json');
  const state={day:'',past:{},pastNote:'',api:'확인 대기',wing:'확인 대기',ads:'확인 대기',note:'',setup:false};
  let task=null,closed=false,slot='';
  const status=()=>({...state,running:!!task});
  async function reports(action,day,time){
    if(action==='begin'){
      await browser.begin();
      state.setup=true;
      state.note='전용 창에서 로그인 후 판매 분석과 광고센터 매출 성장 화면을 별도 탭에 열고 연결을 저장하세요.';
      return;
    }
    if(action==='disable'){
      await browser.close();
      await rm(join(folder,'report-pages.json'),{force:true});
      state.setup=false;
      state.wing=state.ads='연결 꺼짐';
      return;
    }
    if(action==='bind'){
      await browser.bind();
      await rm(file,{force:true});
      state.setup=false;
    }
    if(!await browser.connected()){
      state.wing=state.ads='로그인 화면 연결 필요';
      return;
    }
    let memo={};
    try{memo=JSON.parse(await readFile(file,'utf8'));}catch{}
    const ready=new Date(time+32400000).getUTCHours()>=8;
    for(const kind of ['wing','ads']){
      if(closed)return;
      const stored=kind==='wing'?(store.get(day)??history?.sales.find(s=>s.date===day)):(store.settings().center[day]??history?.center?.[day]);
      const last=memo[kind]?.verified && stored==null ? null : memo[kind];
      if(action==='auto' && last?.day===day && last.verified && (last.ready||!ready)){
        state[kind]=ready?'어제 자료 확인 완료':'오전 8시 이후 다시 확인 예정';
        continue;
      }
      if(action==='auto' && last?.day===day && time-last.time<3600000 && (last.ready||!ready)){
        state[kind]='확인 보류 · 로그인 및 자료 확인';
        continue;
      }
      state[kind]='다운로드 중';
      memo[kind]={day,time,ready,verified:false,lastSuccess:last?.lastSuccess};
      await saveLocal(file,memo);
      try{
        const report=await browser.get(kind,day);
        if(closed||dateAt(now()-86400000)!==day)return;
        const added=await acceptReport(kind,report,day,time,store,history,decode,conflicts);
        if(added)changed();
        memo[kind].verified=true;
        memo[kind].lastSuccess=now();
        state[kind]=ready?'어제 자료 확인 완료':'오전 8시 이후 다시 확인 예정';
      }catch(e){
        memo[kind].conflict=e.message==='conflict';
        state[kind]=e.message==='conflict'?'기존 금액과 달라 직접 대조 필요':
          e.message==='undated'?'판매일과 화면 합계 확인 후 직접 등록 필요':
          '로그인·업체·조회 기간 또는 파일 확인 필요';
      }
      await saveLocal(file,memo);
    }
  }
  // 빠진 날을 WING에서 하루씩 받는다. 최근 날짜부터 한 번에 5일까지, 자동 실행은 날짜마다 하루 한 번만 시도한다.
  async function past(action,day){
    if(!await browser.connected()){state.pastNote='로그인 화면 연결 필요';return;}
    const today=dateAt(now());
    let tried={};
    try{tried=JSON.parse(await readFile(pastFile,'utf8'));}catch{}
    tried=Object.fromEntries(Object.entries(tried).filter(([d,r])=>reportDate(d)&&r&&d>dateAt(now()-40*86400000)));
    state.past=tried;
    const todo=gaps().map(g=>g.date).filter(d=>d<day&&(action==='gaps'||tried[d]?.on!==today)).sort().reverse();
    const list=todo.slice(0,pastLimit);
    let got=0,last=null;
    state.pastNote='';
    for(const [n,date] of list.entries()){
      if(n)await pause();
      if(closed)return;
      tried[date]={on:today,result:'받는 중'};
      let stop=false;
      try{
        const report=await browser.get('wing',date);
        if(closed)return;
        // 앞 날짜와 완전히 같은 판매 자료면 화면이 바뀌지 않은 것으로 보고 저장하지 않는다.
        const rows=await (decode??decodeWing)(report.bytes);
        const print=JSON.stringify(rows.slice(1));
        if(print===last&&wingDay(rows,date).quantity!==0)throw Error('stale');
        last=print;
        if(await acceptReport('wing',report,date,now(),store,history,async()=>rows,conflicts))changed();
        tried[date].result='받음';got++;
      }catch(e){
        const known={conflict:'기존 금액과 달라 대조 필요',mismatch:'파일과 화면이 달라 직접 등록 필요',
          undated:'판매일을 확인하지 못해 직접 등록 필요',stale:'앞 날짜와 같은 파일이라 직접 등록 필요'}[e.message];
        tried[date].result=known??(e instanceof InputError?'파일 확인 필요':'화면 확인 필요');
        stop=!known&&!(e instanceof InputError);
      }
      await saveLocal(pastFile,tried);
      if(stop){
        state.pastNote=date+' 자료를 받지 못해 멈췄습니다. 전용 Edge의 로그인과 WING 판매분석 화면을 확인하세요.';
        return;
      }
    }
    if(list.length)state.pastNote=got+'일을 받았습니다.'+(todo.length>list.length?' 한 번에 '+pastLimit+'일까지 받습니다. 남은 날은 단추를 다시 누르세요.':'');
    else if(action==='gaps')state.pastNote='받을 날짜가 없습니다.';
  }
  function run(action='auto',range={}){
    if(closed||task)return Promise.resolve(status());
    const time=now(), day=dateAt(time-86400000);
    if(action==='range' && !(reportDate(range.from)&&reportDate(range.to)&&range.from<=range.to&&
      range.to<=day&&Date.parse(range.to)-Date.parse(range.from)<31*86400000)){
      state.note=apiMessages[17];
      return Promise.resolve(status());
    }
    if(!['range','gaps'].includes(action))slot=day+(new Date(time+32400000).getUTCHours()>=8?'am':'early');
    state.day=day;
    state.note=action==='range'?'지정 기간은 API만 복구합니다. 과거 WING 판매와 광고비는 파일로 보완하세요.':'';
    let apiCode;
    const work=[];
    if(['auto','retry','all','bind'].includes(action)){
      state.wing=state.ads='확인 중';
    }
    if(['auto','all','retry','range'].includes(action)){
      const args=action==='range'?['--pc-range',range.from,range.to]:action==='retry'?['--pc-range',day,day]:
        action==='all'?['--pc-all']:['--pc-refresh'];
      const prefix=action==='range'?range.from+' ~ '+range.to+' · ':'';
      state.api=prefix+'확인 중';
      work.push(Promise.resolve().then(()=>api(args)).then(code=>{
        apiCode=code;
        const result=action==='range' && code===0?'기간 조회 완료':action==='range' && code===12?'일부 기간 미확인':apiMessages[code];
        state.api=prefix+(result??apiMessages[13]);
      },()=>{apiCode=13;state.api=prefix+apiMessages[13];}));
    }
    if(action==='gaps')work.push(past(action,day).catch(()=>{state.pastNote='지난 자료를 확인하지 못했습니다.';})
      .finally(()=>browser.finish()));
    else if(action!=='range')work.push(reports(action,day,time).then(async()=>{
      // 어제 자료를 받아 로그인과 화면을 확인한 뒤에만 지난 날짜로 넘어간다.
      if(!closed&&['auto','retry','all','bind'].includes(action)&&(state.wing==='어제 자료 확인 완료'||state.wing==='오전 8시 이후 다시 확인 예정'))
        await past(action,day).catch(()=>{state.pastNote='지난 자료를 확인하지 못했습니다.';});
    }).catch(()=>{
      for(const k of ['wing','ads']){
        if(['확인 중','다운로드 중'].includes(state[k]))state[k]='확인 실패';
      }
      state.note='전용 Edge 창에서 로그인 상태와 두 보고서 화면, 수집기 업체 설정을 확인하세요.';
    }).finally(()=>browser.finish()));
    task=Promise.allSettled(work).then(async()=>{
      if(closed || ['range','begin','gaps'].includes(action))return;
      const target=join(folder,'collection-status.json');
      let prior={},memo={};
      try{prior=JSON.parse(await readFile(target,'utf8'));}catch{}
      try{memo=JSON.parse(await readFile(file,'utf8'));}catch{}
      const summary={day,api:apiCode??(prior.day===day?prior.api:undefined),
        apiSuccess:apiCode===0?now():prior.apiSuccess};
      for(const k of ['wing','ads']){
        const r=memo[k];
        const status=state[k]==='연결 꺼짐'||state[k]==='로그인 화면 연결 필요'?'off':
          r?.day!==day?'unknown':r.verified?(r.ready?'ok':'early'):r.conflict?'conflict':'failed';
        summary[k]={status,lastSuccess:r?.lastSuccess};
      }
      if(JSON.stringify(summary)!==JSON.stringify(prior)){
        await saveLocal(target,summary);
        onCheck();
      }
    }).catch(()=>{state.note='수집 상태 저장 실패 · PC 장부 폴더를 확인하세요.';}).finally(()=>{task=null;});
    return task.then(status);
  }
  // Check only the local clock. No repeated calls to Coupang on the UI polling loop.
  const timer=setInterval(()=>{
    const time=now();
    const next=dateAt(time-86400000)+(new Date(time+32400000).getUTCHours()>=8?'am':'early');
    if(!state.setup && next!==slot && next.endsWith('am'))void run();
  },60000);
  timer.unref();
  return {run,status,async close(){closed=true;clearInterval(timer);await browser.close();await task;}};
}
