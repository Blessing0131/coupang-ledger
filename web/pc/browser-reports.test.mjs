import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import writeExcelFile from 'write-excel-file/node';
import {exportReport,labelDay,reportBrowser,wingList} from './browser-reports.mjs';
import {startYesterday} from './yesterday.mjs';
import {openStore} from './store.mjs';

// 2026-12-23에 받은 WING 판매분석 화면의 구조를 옮긴 가짜 화면. 상품과 금액은 가상이다.
function wingPage({account='A12345678',today,file,options=1,scope='판매자배송</b> + <i>🚀</i> <b>로켓그로스',wrongLabel=''}){
 const files={};
 for(let n=0;n<45;n++){
   const date=new Date(Date.parse(today)-n*86400000).toISOString().slice(0,10);
   files[date]=file(date).toString('base64');
 }
 return `<!doctype html><meta charset="utf-8"><style>.x{display:none}</style>
 <header>${account}</header><h1>판매 분석</h1><a>비즈니스 인사이트 무료체험 하기</a>
 <div class="bar"><span><i>🏪</i> <b>${scope}</b></span><span>카테고리</span><span>브랜드 전체</span><button id="open"><span id="when">최근 7일</span></button></div>
 <div id="pop" class="x"><div><h3>날짜 선택</h3></div><div>${['오늘','어제','최근 7일','최근 30일','최근 90일'].map(v=>'<button class="chip">'+v+'</button>').join('')}</div>
 <div id="cal"></div><div><button>초기화</button><button id="ok" disabled>선택완료</button></div></div>
 <h2>옵션 목록 (총 <strong id="n">9</strong>) <small id="label">최근 7일</small></h2>
 <div><button>전체</button><button>판매된 옵션 (1)</button><button>판매 없는 옵션 (0)</button></div>
 <div><span>매출높은 순</span><button id="xl">엑셀 다운로드</button><div id="menu" class="x"><button>기간별 판매</button><button id="items">상품별 판매</button></div></div>
 <script>
 const files=${JSON.stringify(files)},today='${today}',$=id=>document.getElementById(id);
 let from='',to='',chip='';
 const text=d=>Number(d.slice(5,7))+'.'+Number(d.slice(8))+' ('+'일월화수목금토'[new Date(d).getUTCDay()]+')';
 const label=()=>chip||(from===to?text(from):text(from)+' ~ '+text(to));
 const draw=()=>{$('ok').disabled=!to&&!chip;$('ok').textContent=to||chip?"'"+label()+"' 선택":'선택완료';};
 const month=(y,m)=>{
   const box=document.createElement('div');
   box.innerHTML='<p>'+y+'년 '+m+'월</p><div>'+[...'일월화수목금토'].map(w=>'<span>'+w+'</span>').join('')+'</div>';
   for(let d=1;d<=new Date(Date.UTC(y,m,0)).getUTCDate();d++){
     const date=y+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0'),cell=document.createElement('button');
     cell.textContent=d;cell.disabled=date>today;
     cell.onclick=()=>{chip='';if(!from||to){from=date;to='';}else to=date;draw();};
     box.append(cell);
   }
   $('cal').append(box);
 };
 const [y,m]=today.split('-').map(Number);
 month(m===1?y-1:y,m===1?12:m-1);month(y,m);
 $('open').onclick=()=>$('pop').classList.remove('x');
 for(const b of document.querySelectorAll('.chip'))b.onclick=()=>{chip=b.textContent;const d=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);from=to=d;draw();};
 $('ok').onclick=()=>{$('pop').classList.add('x');$('when').textContent=label();
   setTimeout(()=>{$('label').textContent=${JSON.stringify(wrongLabel)}||label();$('n').textContent=${options};},900);};
 $('xl').onclick=()=>$('menu').classList.toggle('x');
 $('items').onclick=()=>{const a=document.createElement('a');a.href='data:application/octet-stream;base64,'+files[from];a.download='x.xlsx';a.click();};
 </script>`;
}
const chromiumPath=process.env.LEDGER_TEST_CHROMIUM;
test('WING 기간 표시는 하루이고 요일까지 맞을 때만 그 날짜로 읽는다',()=>{
 const read=v=>labelDay(v,'2026-12-23');
 assert.equal(read('어제'),'2026-12-22');
 for(const v of ['12.15 (화)','12.15 (화) ~ 12.15 (화)','2026.12.15'])assert.equal(read(v),'2026-12-15');
 for(const v of ['12.15 (수)','12.15 (화) ~ 12.22 (화)','최근 7일','오늘','13.45',''])assert.equal(read(v),null);
 assert.equal(labelDay('12.31 (목)','2027-01-03'),'2026-12-31');
 const text='브랜드 전체\n12.15 (화)\n옵션 ID\n옵션 목록 (총 13)\n12.15 (화)\n전체\n판매된 옵션 (5)';
 assert.deepEqual(wingList(text),{options:13,label:'12.15 (화)',filter:'12.15 (화)'});
 assert.equal(wingList(text+text),null);
});
test('WING 달력에서 어제와 지난 하루를 고르고, 기간이나 범위가 다르면 받지 않는다',{skip:!chromiumPath},async t=>{
 const browser=await chromium.launch({executablePath:chromiumPath,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
 t.after(()=>browser.close());
 const get=async(day,extra={})=>{
   const page=await browser.newPage({acceptDownloads:true});
   await page.route('**/*',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:wingPage({today:'2027-01-03',file:d=>Buffer.from('file '+d),...extra})}));
   try{
     await page.goto('https://wing.coupang.com/sales');
     return await exportReport(page,'wing','A12345678',day,'2027-01-03');
   }finally{await page.close();}
 };
 for(const day of ['2027-01-02','2027-01-01','2026-12-15']){
   const {bytes,evidence}=await get(day,{options:13});
   assert.equal(bytes.toString(),'file '+day);
   assert.deepEqual(evidence,{day,options:13});
 }
 await assert.rejects(get('2026-12-15',{wrongLabel:'12.14 (월)'}),/date/);
 await assert.rejects(get('2026-12-15',{scope:'판매자배송'}),/scope/);
 await assert.rejects(get('2026-11-15'),/control/);
 await assert.rejects(get('2026-12-15',{account:'A87654321'}),/account/);
});

test('전용 창 연결, 가상 두 화면 다운로드, 실제 엑셀과 CSV 검산 및 다른 업체 차단',
 {skip:!process.env.LEDGER_TEST_CHROMIUM},async t=>{
 const folder=mkdtempSync(join(tmpdir(),'offline-reports-'));
 const store=openStore(join(folder,'daily.sqlite3'));
 let context,account='A12345678';
 const day='2027-01-01';
 const rows=[['옵션 ID','상품명','판매방식','주문','매출(원)','판매량','총 매출(원)','총 판매수','총 취소 금액(원)','총 취소된 상품수','즉시 취소된 상품수'],
   ['1','가상','판매자배송',1,10000,1,10000,1,0,0,0]];
 const xlsx=await writeExcelFile([{sheet:'가상',data:rows.map(r=>r.map(value=>({value})))}]).toBuffer();
 const csv=Buffer.from('날짜,집행 광고비(원)\n'+[26,27,28,29,30,31].map(n=>'2026-12-'+n+',100').join('\n')+'\n2027-01-01,0');
 const browser=reportBrowser(folder,account,async()=>{
   context=await chromium.launchPersistentContext(join(folder,'test-profile'),{
     acceptDownloads:true,executablePath:process.env.LEDGER_TEST_CHROMIUM,serviceWorkers:'block',args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
   await context.route('**/*',route=>{
     const url=new URL(route.request().url());
     const wing=url.hostname==='wing.coupang.com';
     if(wing)return route.fulfill({contentType:'text/html; charset=utf-8',body:wingPage({account,today:'2027-01-02',file:()=>xlsx})});
     const link='data:application/octet-stream;base64,'+csv.toString('base64');
     const text='매출 성장 2026-12-26 집행 광고비 600원 어제 0원 <button>최근 7일</button>';
     return route.fulfill({contentType:'text/html; charset=utf-8',body:account+' '+text+' '+day+' <button>조회</button> <a href="'+link+'" download="sample">CSV 다운받기</a>'});
   });
   return context;
 },()=>Date.parse('2027-01-02T08:05:00+09:00'));
 const job=startYesterday({folder,store,browser,api:async()=>0,now:()=>Date.parse('2027-01-02T08:05:00+09:00')});
 t.after(async()=>{await job.close();store.close();rmSync(folder,{recursive:true,force:true});});
 await job.run('begin');
 await context.pages()[0].goto('https://wing.coupang.com/sales?dummy=1');
 await (await context.newPage()).goto('https://ads.coupang.com/growth#test');
 const state=await job.run('bind');
 assert.equal(state.wing,'어제 자료 확인 완료');
 assert.equal(state.ads,'어제 자료 확인 완료');
 assert.doesNotMatch(readFileSync(join(folder,'report-pages.json'),'utf8'),/dummy|#test/);
 assert.equal(store.get(day).amount,10000);
 assert.equal(store.settings().center[day],0);
 account='A87654321';
 const wrong=await job.run('retry');
 assert.match(wrong.wing,/업체/);
 assert.match(wrong.ads,/업체/);
 assert.equal(store.list().length,1);
});
