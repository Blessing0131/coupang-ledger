// 전용 Edge 프로필에서 사용자가 연결한 보고서 화면만 조회한다.
// 쿠키, 암호, 페이지 본문이나 다운로드 주소는 장부 또는 로그로 보내지 않는다.
import {readFile,writeFile,stat,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

const hosts=new Set(['wing.coupang.com','advertising.coupang.com','ads.coupang.com']);
const labels={wing:/판매\s*분석|상품별\s*판매/,ads:/매출\s*성장/};
const kstDay=(ms)=>new Date(ms+32400000).toISOString().slice(0,10);

function reportUrl(value){
  const url=new URL(value);
  if(url.protocol!=='https:'||!hosts.has(url.hostname)||url.port||url.username||url.password||
      /login|auth|account|token|password/i.test(url.pathname))throw Error('page');
  // Never persist query parameters or fragments from an authenticated session.
  return url.origin+url.pathname;
}
export async function saveLocal(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(tmp,JSON.stringify(value),{flag:'wx',mode:0o600});
    await rename(tmp,file);
  }finally{await rm(tmp,{force:true});}
}

async function screen(page,kind,vendor){
  reportUrl(page.url());
  const text=await page.locator('body').innerText({timeout:5000});
  const ids=new Set(text.match(/\bA\d{8}\b/g)??[]);
  if(!labels[kind].test(text)||ids.size!==1||!ids.has(vendor))throw Error('account');
  return text;
}

async function clickOne(page,pattern,optional=false){
  const button=page.getByText(pattern).filter({visible:true});
  if(optional&&await button.count()===0)return;
  if(await button.count()!==1)throw Error('control');
  await button.click({timeout:5000});
}

function dated(text,day){
  const [year,m,d]=day.split('-');
  return new RegExp('(^|[^0-9])'+year+'[./년 -]+0?'+Number(m)+'[./월 -]+0?'+Number(d)+'([^0-9]|$)').test(text);
}

// WING may omit dates in the product export. Require an explicit one-day
// range AND independent net quantity and amount before accepting such a file.
export function salesEvidence(text,day){
  const ranges=[...text.matchAll(/(\d{4})[.\/-](\d{1,2})[.\/-](\d{1,2})\s*[~～–]\s*(\d{4})[.\/-](\d{1,2})[.\/-](\d{1,2})/g)];
  if(ranges.length!==1)return;
  const date=i=>[ranges[0][i],ranges[0][i+1].padStart(2,'0'),ranges[0][i+2].padStart(2,'0')].join('-');
  if(date(1)!==day||date(4)!==day)return;
  const read=pattern=>{
    const hits=[...text.matchAll(pattern)];
    if(hits.length===1)return Number(hits[0][1].replaceAll(',',''));
  };
  const amount=read(/순\s*매출(?:액)?\s*[:：]?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+))\s*원/g);
  const quantity=read(/순\s*판매(?:량|수)\s*[:：]?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+))\s*개/g);
  if(Number.isSafeInteger(amount)&&Number.isSafeInteger(quantity))return {day,amount,quantity};
}

export async function exportReport(page,kind,vendor,day){
  await screen(page,kind,vendor);
  await clickOne(page,kind==='wing'?/^어제$/:/^최근\s*7일$/);
  await clickOne(page,/^(조회|검색|적용)$/,true);
  await page.waitForLoadState('domcontentloaded');
  const datePattern=new RegExp(day.replaceAll('-', '[./년월 -]+'));
  await page.getByText(datePattern).first().waitFor({timeout:5000}).catch(()=>{});
  const text=await screen(page,kind,vendor);
  if(!dated(text,day))throw Error('date');
  if(kind==='wing'&&!/(판매\s*방식\s*[:：]?\s*전체|전체\s*판매\s*방식)/.test(text))throw Error('scope');
  const button=kind==='wing'?/^(옵션별\s*)?엑셀\s*(다운로드|다운받기)$/:/^CSV\s*(다운로드|다운받기)$/i;
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:20000}),clickOne(page,button)]);
  const path=await download.path();
  try{
    if(!path||(await stat(path)).size>12_000_000)throw Error('size');
    const bytes=await readFile(path);
    const checked=await screen(page,kind,vendor);
    if(!dated(checked,day))throw Error('date');
    if(kind==='wing')return {bytes,evidence:salesEvidence(checked,day)};
    const amount=pattern=>{
      const match=text.match(pattern);
      if(!match)throw Error('amount');
      return Number(match[1].replaceAll(',',''));
    };
    const start=kstDay(Date.parse(day)-6*86400000);
    if(!dated(text,start))throw Error('range');
    return {bytes,start,total:amount(/(?:총\s*)?집행\s*광고비\s*[:：]?\s*([\d,]+)\s*원/),
      yesterday:amount(/어제(?:\s*집행\s*광고비)?\s*[:：]?\s*([\d,]+)\s*원/)};
  }finally{await download.delete();}
}

export function reportBrowser(folder,vendor,launch){
  const file=join(folder,'report-pages.json');
  let setup,active;
  const open=async()=>{
    if(!/^A\d{8}$/.test(vendor))throw Error('account');
    if(launch)return launch();
    const {chromium}=await import('playwright-core');
    return chromium.launchPersistentContext(join(folder,'ReportProfile'),{
      channel:'msedge',chromiumSandbox:true,headless:false,acceptDownloads:true,locale:'ko-KR',timezoneId:'Asia/Seoul',
      timeout:20000
    });
  };
  async function settings(){
    const value=JSON.parse(await readFile(file,'utf8'));
    return {wing:reportUrl(value.wing),ads:reportUrl(value.ads)};
  }
  return {
    async connected(){try{await settings();return true;}catch{return false;}},
    async begin(){
      if(setup)await setup.close();
      setup=await open();
      setup.on('close',()=>{setup=null;});
      const page=setup.pages()[0]??await setup.newPage();
      await page.goto('https://wing.coupang.com/',{waitUntil:'domcontentloaded',timeout:20000});
    },
    async bind(){
      if(!setup)throw Error('setup');
      const links={};
      for(const kind of ['wing','ads']){
        const candidates=[];
        for(const page of setup.pages()){
          try{
            await screen(page,kind,vendor);
            candidates.push(reportUrl(page.url()));
          }catch{ /* other tabs, login or wrong shop */ }
        }
        if(candidates.length!==1)throw Error('pages');
        links[kind]=candidates[0];
      }
      if(links.wing===links.ads)throw Error('pages');
      await saveLocal(file,links);
      await setup.close();
    },
    async get(kind,day){
      if(setup)throw Error('setup');
      const paths=await settings();
      active??=await open();
      const page=await active.newPage();
      try{
        await page.goto(paths[kind],{waitUntil:'domcontentloaded',timeout:20000});
        await page.getByText(labels[kind]).first().waitFor({timeout:10000});
        return await exportReport(page,kind,vendor,day);
      }finally{await page.close().catch(()=>{});}
    },
    async finish(){await active?.close().catch(()=>{});active=null;},
    async close(){await setup?.close().catch(()=>{});await this.finish();}
  };
}
