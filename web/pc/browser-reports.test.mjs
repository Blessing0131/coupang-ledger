import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import writeExcelFile from 'write-excel-file/node';
import {reportBrowser} from './browser-reports.mjs';
import {startYesterday} from './yesterday.mjs';
import {openStore} from './store.mjs';

test('전용 창 연결, 가상 두 화면 다운로드, 실제 엑셀과 CSV 검산 및 다른 업체 차단',
 {skip:!process.env.LEDGER_TEST_CHROMIUM},async t=>{
 const folder=mkdtempSync(join(tmpdir(),'offline-reports-'));
 const store=openStore(join(folder,'daily.sqlite3'));
 let context,account='A12345678';
 const day='2027-01-01';
 const rows=[['판매일','옵션 ID','상품명','판매방식','주문','매출(원)','판매량','총 매출(원)','총 판매수','총 취소 금액(원)','총 취소된 상품수','즉시 취소된 상품수'],
   [day,'1','가상','판매자배송',1,10000,1,10000,1,0,0,0]];
 const xlsx=await writeExcelFile([{sheet:'가상',data:rows.map(r=>r.map(value=>({value})))}]).toBuffer();
 const csv=Buffer.from('날짜,집행 광고비(원)\n'+[26,27,28,29,30,31].map(n=>'2026-12-'+n+',100').join('\n')+'\n2027-01-01,0');
 const browser=reportBrowser(folder,account,async()=>{
   context=await chromium.launchPersistentContext(join(folder,'test-profile'),{
     acceptDownloads:true,executablePath:process.env.LEDGER_TEST_CHROMIUM,serviceWorkers:'block',args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
   await context.route('**/*',route=>{
     const url=new URL(route.request().url());
     const wing=url.hostname==='wing.coupang.com';
     const link='data:application/octet-stream;base64,'+(wing?xlsx:csv).toString('base64');
     const text=wing?'판매 분석 판매방식 전체 <button>어제</button>':'매출 성장 2026-12-26 집행 광고비 600원 어제 0원 <button>최근 7일</button>';
     return route.fulfill({contentType:'text/html; charset=utf-8',body:account+' '+text+' '+day+' <button>조회</button> <a href="'+link+'" download="sample">'+(wing?'옵션별 엑셀 다운로드':'CSV 다운받기')+'</a>'});
   });
   return context;
 });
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
