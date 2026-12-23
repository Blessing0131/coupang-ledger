// One SELF application, read-only orders. Only authentication uses POST.
import {hash} from 'bcryptjs';
import {spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {saveLocal} from './browser-reports.mjs';
import {sku,smartAction,smartDays} from './smartstore.mjs';
import {reportDate} from './lib/daily-reports.ts';
import {InputError} from './wing.mjs';

const base='https://api.commerce.naver.com/external/v1/';
const kst=ms=>new Date(ms+32400000).toISOString().slice(0,10);
const shift=(date,n)=>new Date(Date.parse(date)+86400000*n).toISOString().slice(0,10);
const formatError='응답의 결제일·주문번호·잔여 수량·금액 또는 페이지를 확인하세요.';
function ensure(value,message=formatError){if(!value)throw new InputError(message);}
const validWon=v=>Number.isSafeInteger(v)&&v>=0;
const numberId=v=>typeof v==='string'&&/^\d{1,30}$/.test(v);
const limited='네이버 호출 한도에 도달했습니다. 잠시 후 다시 시도하세요.';
const refused='주문 조회가 거절됐습니다. 조회 가능 기간과 권한을 확인하세요.';
const auth='네이버 인증에 실패했습니다. 발급 정보, 주문 조회 권한, 허용 IP와 PC 시각을 확인하세요.';

// 호출 한도(429)는 잠깐 쉬고 몇 번 다시 묻는다. 그래도 막히면 멈추고 남은 날짜를 알려 준다.
export const RATE_WAITS=[5000,15000,30000];
export const RANGE_DAYS=366;
export function naverClient({id,secret},{request=fetch,now=Date.now,pause=delay,waits=RATE_WAITS}={}){
  ensure(typeof id==='string'&&id.length>0&&id.length<=128&&typeof secret==='string'&&
    /^\$2[aby]\$(0[4-9]|1[0-4])\$[./A-Za-z0-9]{22}$/.test(secret),auth);
  let token='',until=0;
  async function send(path,options){
    for(let attempt=0;;attempt++){
      const res=await request(base+path,{...options,redirect:'error',signal:AbortSignal.timeout(20000)});
      if(res.status!==429)return res;
      ensure(attempt<waits.length,limited);
      // 네이버가 기다릴 시간을 알려 주면 따르되 1분을 넘기지 않는다.
      const after=Number(res.headers?.get?.('retry-after'));
      await pause(after>0?Math.min(after*1000,60000):waits[attempt]);
    }
  }
  async function login(){
    const timestamp=String(now());
    const sign=Buffer.from(await hash(id+'_'+timestamp,secret)).toString('base64');
    const body=new URLSearchParams({client_id:id,timestamp,client_secret_sign:sign,grant_type:'client_credentials',type:'SELF'});
    const res=await send('oauth2/token',{method:'POST',body});
    ensure(res.ok,auth);
    const data=await res.json();
    ensure(typeof data.access_token==='string'&&data.access_token,auth);
    token=data.access_token;
    until=now()+Math.max(0,(Number(data.expires_in)||0)-120)*1000;
  }
  async function pageData(query,retry=true){
    if(now()>=until||!token)await login();
    const res=await send('pay-order/seller/product-orders?'+query,{headers:{Authorization:'Bearer '+token}});
    if(res.status===401&&retry){token='';return pageData(query,false);}
    ensure(res.status!==401&&res.status!==403,auth);
    ensure(res.ok,refused);
    return (await res.json()).data;
  }
  return async date=>{
    ensure(reportDate(date));
    const rows=[];
    for(let page=1;page<=100;page++){
      const query=new URLSearchParams({from:date+'T00:00:00.000+09:00',to:date+'T23:59:59.999+09:00',
        rangeType:'PAYED_DATETIME',quantityClaimCompatibility:'true',page:String(page),pageSize:'300'});
      const data=await pageData(query);
      ensure(Array.isArray(data?.contents)&&data.pagination?.page===page&&typeof data.pagination.hasNext==='boolean');
      rows.push(...data.contents);
      if(!data.pagination.hasNext)return rows;
      ensure(data.contents.length>0);
      await pause(500);
    }
    throw new InputError('하루 조회가 100쪽을 넘었습니다. 저장하지 않았습니다.');
  };
}

// 구매확정·취소·반품이 끝나지 않은 주문은 나중에 금액이 줄어들 수 있다.
const unfinished=p=>!['PURCHASE_DECIDED','CANCELED','RETURNED','EXCHANGED'].includes(p.productOrderStatus)||
  (!!p.claimStatus&&(p.claimStatus==='COLLECT_DONE'||!/_(DONE|REJECT)$/.test(p.claimStatus)));

// 상품명과 옵션 이름은 PC에만 남긴다. 사용자는 구매자가 글자를 쓰는 주문제작 옵션을 팔지 않는다(2026-12-23 확인).
const productName=v=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,200):'';

// 나중에 주문제작 옵션이 생겨도 구매자 글이 남지 않게, 전화번호·이메일 같은 글자가 있거나
// 같은 옵션 번호인데 글자가 주문마다 다르면 그 옵션 이름은 저장하지 않는다.
function safeOptions(items,saved){
  const names=new Map();
  const add=i=>{if(i.option&&i.optionName){const k=i.product+'/'+i.option;names.set(k,(names.get(k)??new Set()).add(i.optionName));}};
  for(const d of saved)for(const i of d.items)add(i);
  for(const i of items)add(i);
  for(const i of items)if(i.optionName&&(/\d[\d\s.-]{6,}\d|@/.test(i.optionName)||names.get(i.product+'/'+i.option).size>1))delete i.optionName;
}

function normalize(rows,date,share){
  const seen=new Set(),items=[];
  let amount=0,quantity=0,channel=null;
  for(const row of rows){
    const p=row?.content?.productOrder,line=row?.productOrderId,time=row?.content?.order?.paymentDate;
    ensure(p&&numberId(line)&&(!p.productOrderId||line===p.productOrderId)&&!seen.has(line)&&numberId(p.productId));
    ensure(typeof time==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(time)&&Number.isFinite(Date.parse(time))&&kst(Date.parse(time))===date);
    seen.add(line);
    ensure(typeof p.merchantChannelId==='string'&&/^[\w.-]{1,150}$/.test(p.merchantChannelId));
    channel??=p.merchantChannelId;
    ensure(channel===p.merchantChannelId,'여러 판매 채널이 확인돼 저장하지 않았습니다.');
    const status=p.productOrderStatus;
    const closed=['CANCELED','RETURNED'].includes(status);
    ensure(closed||['PAYED','DELIVERING','DELIVERED','PURCHASE_DECIDED','EXCHANGED'].includes(status));
    const q=p.remainQuantity,a=p.remainPaymentAmount;
    ensure(validWon(q)&&validWon(a)&&(!closed||q===0)&&(q>0||a===0)&&
      (p.initialQuantity==null||validWon(p.initialQuantity)&&q<=p.initialQuantity));
    const adjusted=!!p.claimStatus||status==='EXCHANGED'||p.initialQuantity!==q;
    // Only use itemised commissions when the independent projected settlement agrees.
    const fields=[p.paymentCommission,p.saleCommission,p.channelCommission,p.knowledgeShoppingSellingInterlockCommission];
    const sum=fields.reduce((s,v)=>s+(v??0),0);
    const reconciled=!adjusted&&validWon(fields[0])&&fields.every(v=>v==null||validWon(v))&&
      validWon(p.expectedSettlementAmount)&&a-sum===p.expectedSettlementAmount;
    const fee=reconciled?sum:!q&&fields.every(v=>v===0||v==null)?0:null;
    const option=p.itemNo||null;
    ensure(!option||typeof option==='string'&&/^[\w.-]{1,100}$/.test(option));
    const name=productName(p.productName);
    const optionName=option?productName(p.productOption):'';
    items.push({line,product:p.productId,option,...(name&&{name}),...(optionName&&{optionName}),quantity:q,amount:a,fee,unknownOption:!!p.productOption&&!option,review:adjusted||!!p.productOption&&!option,open:unfinished(p)});
    quantity+=q;amount+=a;
    ensure(validWon(quantity)&&validWon(amount));
  }
  return {source:'smartstore',origin:'naver',channel,date,quantity,amount,items,share:false,profitShare:share};
}

// 자동 조회는 최근 7일 말고도, 아직 끝나지 않은 주문이 있는 결제일을 계속 다시 본다.
// 예전 버전이 저장해 상태를 모르는 날은 45일, 끝나지 않은 것을 아는 날은 90일까지.
export function openDates(days,today){
  const age=date=>(Date.parse(today)-Date.parse(date))/86400000;
  return days.filter(d=>d.origin==='naver'&&age(d.date)>7&&
    d.items.some(i=>i.open===true?age(d.date)<=90:i.open===undefined&&age(d.date)<=45))
    .map(d=>d.date).sort().reverse();
}

// 이름 없이 저장된 상품·옵션마다 가장 최근에 팔린 하루만 골라 다시 묻는다. 한 날에 여러 상품이 있으면 한 번에 채운다.
export function nameDates(days,tried=[]){
  const done=new Set(tried),dates=[];
  for(const d of days)for(const i of d.items)if(i.name)done.add(sku(i));
  for(const d of days.filter(d=>d.origin==='naver').sort((a,b)=>b.date.localeCompare(a.date))){
    const ids=[...new Set(d.items.map(sku))].filter(id=>!done.has(id));
    if(!ids.length)continue;
    for(const id of ids)done.add(id);
    dates.push([d.date,ids]);
  }
  return dates;
}

// 멈춘 뒤 남은 날짜를 사용자에게 알려 주는 문구.
function leftText(left){
  const sorted=[...left].sort();
  return '남은 날짜 '+left.length+'일('+(sorted.length>1?sorted[0]+'~'+sorted.at(-1):sorted[0])+') · 같은 기간으로 다시 누르면 남은 날짜부터 이어서 받습니다.';
}

export async function collectDay(folder,read,date,share){
  const day=normalize(await read(date),date,share);
  safeOptions(day.items,smartDays(folder).filter(d=>d.date!==date));
  const old=smartAction(folder,'preview',day);
  if(old)day.profitShare=old.profitShare;
  return smartAction(folder,'save',day,old);
}

// Pass bytes via stdin only. CurrentUser DPAPI is tied to the Windows account.
function dpapi(input,decrypt){
  const command="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "+
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); '+
    '$o=[Security.Cryptography.ProtectedData]::'+(decrypt?'Unprotect':'Protect')+
    '($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($o))';
  return new Promise((resolve,reject)=>{
    const child=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:15000,stdio:['pipe','pipe','ignore']});
    let out='';
    child.stdout.on('data',b=>{out+=b;});
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.on('close',code=>code===0&&out?resolve(out):reject(new Error()));
    child.stdin.end(input);
  });
}
function windowsVault(folder){
  const file=join(folder,'.naver.env');
  return {
    exists:()=>existsSync(file),
    async save(config){await saveLocal(file,await dpapi(Buffer.from(JSON.stringify(config)).toString('base64'),false));},
    async read(){return JSON.parse(Buffer.from(await dpapi(JSON.parse(readFileSync(file,'utf8')),true),'base64').toString());},
    clear:()=>rm(file,{force:true})
  };
}

export function startNaver({folder,changed,now=Date.now,vault=windowsVault(folder),client=naverClient,pause=delay}){
  const file=join(folder,'naver-status.json');
  let status={},running,closing=false,read;
  try{status=JSON.parse(readFileSync(file,'utf8'));}catch{/* first start */}
  const view=()=>{const {nameTried:unused,...shown}=status;return {...shown,connected:vault.exists(),busy:!!running};};
  async function work({action,id,secret,share,from,to}){
    const today=kst(now()),yesterday=shift(today,-1);
    const setup=action==='connect';
    if(setup)ensure(typeof share==='boolean',auth);
    if(action==='disconnect'){
      await vault.clear();read=null;status={outstanding:status.outstanding,message:'연결 해제 · 판매 장부는 보존했습니다.'};
      await saveLocal(file,status);changed();
      return;
    }
    if(!setup&&!vault.exists())return;
    const rested=action==='auto'&&status.autoDate===today&&now()-status.autoAt<21600000&&now()>=status.autoAt;
    // 상품·옵션 이름이 빈 날. 자동으로는 한 번에 31일까지, 상품마다 한 번만 묻는다. 단추는 다시 묻는다.
    const names=new Map(['auto','connect'].includes(action)?nameDates(smartDays(folder),status.nameTried).slice(0,31):
      action==='names'?nameDates(smartDays(folder)):[]);
    if(rested&&!names.size)return;
    if(action==='names'&&!names.size){
      status={...status,message:'이름이 빠진 네이버 상품이 없습니다.'};
      await saveLocal(file,status);
      return;
    }
    let dates=[yesterday,today];
    const outstanding=new Set(status.outstanding??[]);
    const range=action==='range';
    let resumed=false;
    if(range){
      ensure(reportDate(from)&&reportDate(to)&&from<=to&&to<=today&&Date.parse(to)-Date.parse(from)<=(RANGE_DAYS-1)*86400000,
        '오늘까지 1~'+RANGE_DAYS+'일 범위를 선택하세요.');
      // 같은 기간을 다시 누르면 멈췄던 곳부터 이어서 받는다.
      const left=status.resume;
      if(left?.from===from&&left?.to===to&&Array.isArray(left.dates)&&left.dates.length&&
        left.dates.every(d=>reportDate(d)&&d>=from&&d<=to)){
        dates=[...left.dates];resumed=true;
      }else{
        dates=[];
        for(let d=to;d>=from;d=shift(d,-1))dates.push(d);
      }
    }else if(action==='names'||rested)dates=[];
    else if(action==='auto'||setup){
      for(let i=2;i<=7;i++)dates.push(shift(today,-i));
      const days=smartDays(folder);
      const manual=new Set(days.filter(d=>d.origin!=='naver').map(d=>d.date));
      const missed=[...outstanding].filter(d=>d>=shift(today,-90)&&!manual.has(d));
      dates=[...new Set([...dates,...missed,...openDates(days,today)])];
      status.autoDate=today;status.autoAt=now();
    }
    // 이름만 채우려고 다시 받는 날은 실패해도 '확인하지 못한 날'로 표시하지 않는다. 금액은 이미 저장돼 있다.
    const nameOnly=new Set([...names.keys()].filter(d=>!dates.includes(d)));
    dates=[...dates,...nameOnly];
    const nameTried=new Set(status.nameTried??[]);
    const previousResume=status.resume;
    if(range)delete status.resume;
    status={...status,message:resumed?'멈췄던 날짜부터 이어서 받습니다.':'네이버 주문을 확인하고 있습니다.',
      failed:[],checked:[],attempt:now(),progress:{done:0,total:dates.length}};
    const skipped=new Set();
    try{
      const config=setup?{id,secret,share:share===true}:await vault.read();
      const load=setup?client(config):(read??=client(config));
      let stored=false,streak=0,reason='';
      for(const date of dates){
        if(closing)break;
        status.current=date;
        status.progress={done:status.checked.length+skipped.size,total:dates.length};
        try{
          const updated=await collectDay(folder,load,date,config.share);
          if(updated)status.lastChange=now();
          if(setup&&!stored){
            await vault.save(config);read=load;stored=true;
          }
          outstanding.delete(date);
          status.checked.push(date);
          status.lastSuccess=now();
          streak=0;
        }catch(e){
          // 인증 실패와 호출 한도, 처음 연결의 실패, 연달은 실패는 멈춘다. 그 밖에는 그 날짜만 건너뛴다.
          if(!nameOnly.has(date))status.failed.push(date);
          if(e instanceof InputError&&![auth,limited].includes(e.message))for(const id of names.get(date)??[])nameTried.add(id);
          if([auth,limited].includes(e.message)||(setup&&!stored))throw e;
          if(!(e instanceof InputError)||!e.message.startsWith('수기 자료')){
            reason||=date+' · '+(e instanceof InputError?e.message:'네이버 조회 또는 PC 저장 실패 · 인터넷과 Windows 계정을 확인하세요.');
            // 형식 오류는 날짜마다 다를 수 있어 계속 본다. 인터넷·서버 거절이 세 번 이어지면 그만둔다.
            if((!(e instanceof InputError)||e.message===refused)&&++streak===3)throw e;
          }
          skipped.add(date);
        }
        if(date!==dates.at(-1))await pause(550);
      }
      status.message=reason?'일부 날짜를 확인하지 못했습니다. '+reason:
        status.failed.length?'수기 자료는 보존했습니다.':'네이버 결제일 조회 완료';
      if(names.size&&!closing){
        const asked=new Set([...names.values()].flat()),left=nameDates(smartDays(folder)).flatMap(([,ids])=>ids).filter(id=>asked.has(id)).length;
        status.message+=' · 상품·옵션 '+(asked.size-left)+'개의 이름을 채웠습니다.'+(left?' '+left+'개는 네이버에서 이름을 받지 못했습니다.':'');
      }
      if(range&&closing){
        const left=dates.filter(d=>!status.checked.includes(d)&&!skipped.has(d));
        if(left.length){status.resume={from,to,dates:left};status.message='창을 닫아 멈췄습니다. '+leftText(left);}
      }
    }catch(e){
      const message=e instanceof InputError||[auth,limited].includes(e.message)?e.message:'네이버 조회 또는 PC 저장 실패 · 인터넷과 Windows 계정을 확인하세요.';
      const left=dates.filter(d=>!status.checked.includes(d)&&!skipped.has(d));
      if(range){
        // 긴 기간은 아직 묻지 않은 날짜까지 실패 목록에 넣지 않는다. 같은 기간을 다시 누르면 이어서 받는다.
        status.failed=[...skipped];
        if(left.length)status.resume={from,to,dates:left};
        status.message=message+(left.length?' · '+leftText(left):'');
      }else{
        status.message=message;
        status.failed=dates.filter(d=>!status.checked.includes(d)&&!nameOnly.has(d));
      }
    }finally{
      if(range&&!status.resume&&previousResume&&(previousResume.from!==from||previousResume.to!==to))status.resume=previousResume;
      delete status.progress;
      for(const d of status.failed)outstanding.add(d);
      status.outstanding=[...outstanding].sort();
      // 이번에 받았는데도 이름이 없는 상품은 네이버가 주지 않은 것이라 자동으로 다시 묻지 않는다.
      const checked=new Set(status.checked);
      if(checked.size)for(const d of smartDays(folder))if(checked.has(d.date))for(const i of d.items)if(!i.name)nameTried.add(sku(i));
      status.nameTried=[...nameTried];
      delete status.current;
      await saveLocal(file,status);
      changed();
    }
  }
  function run(input){
    ensure(!running,'네이버 조회가 진행 중입니다.');
    ensure(['connect','disconnect','range','auto','recent','names'].includes(input.action),'네이버 작업을 확인하세요.');
    running=work(input).finally(()=>{running=null;});
    return running;
  }
  return {status:view,run,async close(){closing=true;await running?.catch(()=>{});}};
}
