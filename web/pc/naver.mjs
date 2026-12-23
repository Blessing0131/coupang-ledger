// One SELF application, read-only orders. Only authentication uses POST.
import {hash} from 'bcryptjs';
import {spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {saveLocal} from './browser-reports.mjs';
import {smartAction,smartDays} from './smartstore.mjs';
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

export function naverClient({id,secret},{request=fetch,now=Date.now,pause=delay}={}){
  ensure(typeof id==='string'&&id.length>0&&id.length<=128&&typeof secret==='string'&&
    /^\$2[aby]\$(0[4-9]|1[0-4])\$[./A-Za-z0-9]{22}$/.test(secret),auth);
  let token='',until=0;
  async function send(path,options){
    const res=await request(base+path,{...options,redirect:'error',signal:AbortSignal.timeout(20000)});
    ensure(res.status!==429,limited);
    return res;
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
    items.push({line,product:p.productId,option,quantity:q,amount:a,fee,unknownOption:!!p.productOption&&!option,review:adjusted||!!p.productOption&&!option,open:unfinished(p)});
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

export async function collectDay(folder,read,date,share){
  const day=normalize(await read(date),date,share);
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
  const view=()=>({...status,connected:vault.exists(),busy:!!running});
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
    if(action==='auto'&&status.autoDate===today&&now()-status.autoAt<21600000&&now()>=status.autoAt)return;
    let dates=[yesterday,today];
    const outstanding=new Set(status.outstanding??[]);
    if(action==='range'){
      ensure(reportDate(from)&&reportDate(to)&&from<=to&&to<=today&&Date.parse(to)-Date.parse(from)<=30*86400000,
        '오늘까지 1~31일 범위를 선택하세요.');
      dates=[];
      for(let d=to;d>=from;d=shift(d,-1))dates.push(d);
    }else if(action==='auto'||setup){
      for(let i=2;i<=7;i++)dates.push(shift(today,-i));
      const days=smartDays(folder);
      const manual=new Set(days.filter(d=>d.origin!=='naver').map(d=>d.date));
      const missed=[...outstanding].filter(d=>d>=shift(today,-90)&&!manual.has(d));
      dates=[...new Set([...dates,...missed,...openDates(days,today)])];
      status.autoDate=today;status.autoAt=now();
    }
    status={...status,message:'네이버 주문을 확인하고 있습니다.',failed:[],checked:[],attempt:now()};
    try{
      const config=setup?{id,secret,share:share===true}:await vault.read();
      const load=setup?client(config):(read??=client(config));
      let stored=false,streak=0,reason='';
      for(const date of dates){
        if(closing)break;
        status.current=date;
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
          status.failed.push(date);
          if([auth,limited].includes(e.message)||(setup&&!stored))throw e;
          if(!(e instanceof InputError)||!e.message.startsWith('수기 자료')){
            reason||=date+' · '+(e instanceof InputError?e.message:'네이버 조회 또는 PC 저장 실패 · 인터넷과 Windows 계정을 확인하세요.');
            // 형식 오류는 날짜마다 다를 수 있어 계속 본다. 인터넷·서버 거절이 세 번 이어지면 그만둔다.
            if((!(e instanceof InputError)||e.message===refused)&&++streak===3)throw e;
          }
        }
        if(date!==dates.at(-1))await pause(550);
      }
      status.message=reason?'일부 날짜를 확인하지 못했습니다. '+reason:
        status.failed.length?'수기 자료는 보존했습니다.':'네이버 결제일 조회 완료';
    }catch(e){
      status.message=e instanceof InputError?e.message:'네이버 조회 또는 PC 저장 실패 · 인터넷과 Windows 계정을 확인하세요.';
      status.failed=dates.filter(d=>!status.checked.includes(d));
    }finally{
      for(const d of status.failed)outstanding.add(d);
      status.outstanding=[...outstanding].sort();
      delete status.current;
      await saveLocal(file,status);
      changed();
    }
  }
  function run(input){
    ensure(!running,'네이버 조회가 진행 중입니다.');
    ensure(['connect','disconnect','range','auto','recent'].includes(input.action),'네이버 작업을 확인하세요.');
    running=work(input).finally(()=>{running=null;});
    return running;
  }
  return {status:view,run,async close(){closing=true;await running?.catch(()=>{});}};
}
