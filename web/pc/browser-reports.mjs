// 전용 Edge 프로필에서 사용자가 연결한 보고서 화면만 조회한다.
// 쿠키, 암호, 페이지 본문이나 다운로드 주소는 장부 또는 로그로 보내지 않는다.
import {readFile,writeFile,stat,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {reportDate} from './lib/daily-reports.ts';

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

// 2026-12-23 WING 판매분석 화면. 날짜 칸을 누르면 달력이 열리고, 하루를 고른 뒤 아래 선택 단추를 눌러야 조회된다.
const gap=ms=>new Promise(done=>setTimeout(done,ms));
const flat=text=>text.replace(/\s+/g,' ');
const scopeAll=/판매자배송\s*\+\s*\S{0,4}\s*로켓그로스\s*\S{0,2}\s*카테고리\s*\S{0,2}\s*브랜드\s*전체/;
const dateText='(?:(\\d{4}|\\d{2})\\s*[.\\/년-]\\s*)?(\\d{1,2})\\s*[.\\/월-]\\s*(\\d{1,2})\\s*[.일]?(?:\\s*\\(([일월화수목금토])\\))?';
const period='(?:(?:\\d{2,4} ?[.\\/년-] ?)?\\d{1,2} ?[.\\/월-] ?\\d{1,2} ?[.일]?(?: ?\\([일월화수목금토]\\))?)';
const filterLabel=new RegExp('브랜드 ?전체 ?\\S{0,2}? ?(어제|'+period+'(?: ?[~～–-] ?'+period+')?)');
const shiftDay=(date,n)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);
// '12.15 (화)'처럼 해가 없는 표시는 오늘 이전의 가장 가까운 그 날짜로 읽고 요일까지 맞춘다. 하루가 아니면 null.
export function labelDay(label,today){
  if(/^어제$/.test(label))return shiftDay(today,-1);
  const date=new RegExp(dateText,'g'),found=[...label.matchAll(date)];
  if(!found.length||found.length>2||label.replace(date,'').replace(/[\s~～–-]/g,''))return null;
  const days=found.map(([,y,m,d,week])=>{
    const tail='-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'),year=Number(today.slice(0,4));
    const value=y?(y.length===2?'20'+y:y)+tail:(year+tail<=today?year:year-1)+tail;
    return reportDate(value)&&(!week||'일월화수목금토'[new Date(value).getUTCDay()]===week)?value:null;
  });
  return days.every(d=>d===days[0])?days[0]:null;
}
// 조회 중인 기간은 위쪽 날짜 칸과 옵션 목록 제목 옆, 두 곳에 나온다.
export function wingList(text){
  const all=flat(text),hits=[...all.matchAll(/옵션 목록 ?\( ?총 ?([\d,]+) ?\) ?(.{1,40}?) ?전체 ?판매된 옵션/g)];
  const bar=all.match(filterLabel);
  if(hits.length!==1||!bar)return null;
  return {options:Number(hits[0][1].replaceAll(',','')),label:hits[0][2],filter:bar[1]};
}

async function one(locator){
  const seen=locator.filter({visible:true});
  if(await seen.count()!==1)throw Error('control');
  return seen;
}
async function pickWingDay(page,day,today){
  const title=page.getByText(/^날짜 선택$/).filter({visible:true});
  const openers=page.getByText(/^(오늘|어제|최근\s*\d+일|\d{2,4}\s*[.년\/-].{3,30})$/).filter({visible:true});
  // 같은 글이 목록 제목 옆에도 있으므로 위에서부터 눌러 달력이 열리는 것을 찾는다.
  for(let n=0;n<Math.min(await openers.count(),3)&&!await title.count();n++){
    await openers.nth(n).click({timeout:5000});
    await title.first().waitFor({timeout:3000}).catch(()=>{});
  }
  if(await title.count()!==1)throw Error('control');
  const box=page.locator('div,section,dialog,form').filter({has:page.getByText(/^날짜 선택$/)})
    .filter({has:page.getByText(/^초기화$/)}).filter({visible:true}).last();
  if(day===shiftDay(today,-1))await (await one(box.getByText(/^어제$/))).click({timeout:5000});
  else{
    const [year,month,date]=day.split('-').map(Number);
    const panel=box.locator('div,section,table').filter({has:page.getByText(new RegExp('^'+year+'년\\s*'+month+'월$'))})
      .filter({has:page.getByText(/^토$/)}).filter({has:page.getByText(/^15$/)}).filter({visible:true}).last();
    if(!await panel.count())throw Error('control');
    const cell=await one(panel.getByText(new RegExp('^'+date+'$')));
    // 첫 번째는 시작일, 두 번째는 종료일이다.
    await cell.click({timeout:5000});
    await gap(300);
    await cell.click({timeout:5000});
  }
  await gap(300);
  // 단추에 고른 기간이 "'12.15 (화)' 선택"처럼 나온다. 하루가 맞을 때만 누른다.
  const chosen=box.getByText(/^['‘’].+['‘’]\s*선택$/);
  await chosen.first().waitFor({timeout:5000});
  const done=await one(chosen);
  if(labelDay((await done.innerText()).trim().replace(/^['‘’]|['‘’]\s*선택$/g,''),today)!==day)throw Error('date');
  await done.click({timeout:5000});
  await title.first().waitFor({state:'hidden',timeout:5000});
}
async function wingReport(page,vendor,day,today){
  await pickWingDay(page,day,today);
  await page.waitForLoadState('networkidle',{timeout:10000}).catch(()=>{});
  const read=async()=>{
    const text=await screen(page,'wing',vendor),list=wingList(text);
    if(!scopeAll.test(flat(text)))throw Error('scope');
    if(!list||[list.label,list.filter].some(v=>labelDay(v,today)!==day))throw Error('date');
    return list;
  };
  // 조회가 끝날 때까지 기다린다. 기간과 옵션 수가 두 번 이어서 같아야 한다.
  let list=null;
  for(let n=0;n<20;n++){
    const next=await read().catch(e=>{if(n===19||e.message!=='date')throw e;return null;});
    if(next&&next.options===list?.options)break;
    list=next;
    await gap(700);
    if(n===19)throw Error('date');
  }
  await clickOne(page,/^엑셀\s*다운로드$/);
  const menu=page.locator('div,ul,section').filter({has:page.getByText(/^기간별\s*판매$/)})
    .filter({has:page.getByText(/^상품별\s*판매$/)}).filter({visible:true}).last();
  await menu.waitFor({timeout:5000});
  const item=await one(menu.getByText(/^상품별\s*판매$/));
  const bytes=await save(page,()=>item.click({timeout:5000}));
  if((await read()).options!==list.options)throw Error('date');
  return {bytes,evidence:{day,options:list.options}};
}
async function save(page,click){
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:20000}),click()]);
  try{
    const path=await download.path();
    if(!path||(await stat(path)).size>12_000_000)throw Error('size');
    return await readFile(path);
  }finally{await download.delete();}
}

export async function exportReport(page,kind,vendor,day,today=kstDay(Date.now())){
  await screen(page,kind,vendor);
  if(kind==='wing')return wingReport(page,vendor,day,today);
  await clickOne(page,/^최근\s*7일$/);
  await clickOne(page,/^(조회|검색|적용)$/,true);
  await page.waitForLoadState('domcontentloaded');
  const datePattern=new RegExp(day.replaceAll('-', '[./년월 -]+'));
  await page.getByText(datePattern).first().waitFor({timeout:5000}).catch(()=>{});
  const text=await screen(page,kind,vendor);
  if(!dated(text,day))throw Error('date');
  const bytes=await save(page,()=>clickOne(page,/^CSV\s*(다운로드|다운받기)$/i));
  if(!dated(await screen(page,kind,vendor),day))throw Error('date');
  const amount=pattern=>{
    const match=text.match(pattern);
    if(!match)throw Error('amount');
    return Number(match[1].replaceAll(',',''));
  };
  const start=kstDay(Date.parse(day)-6*86400000);
  if(!dated(text,start))throw Error('range');
  return {bytes,start,total:amount(/(?:총\s*)?집행\s*광고비\s*[:：]?\s*([\d,]+)\s*원/),
    yesterday:amount(/어제(?:\s*집행\s*광고비)?\s*[:：]?\s*([\d,]+)\s*원/)};
}

export function reportBrowser(folder,vendor,launch,now=Date.now){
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
        return await exportReport(page,kind,vendor,day,kstDay(now()));
      }finally{await page.close().catch(()=>{});}
    },
    async finish(){await active?.close().catch(()=>{});active=null;},
    async close(){await setup?.close().catch(()=>{});await this.finish();}
  };
}
