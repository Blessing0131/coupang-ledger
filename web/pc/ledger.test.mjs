import assert from 'node:assert/strict';
import test from 'node:test';
import { adjust, priceDays, previewFile, receiptStatus } from './ledger.mjs';

test('서울 날짜로 전날과 오전 8시를 판정하고 광고비 0원은 누락에서 제외한다',()=>{
  const days=['2025-12-29','2025-12-30','2025-12-31','2026-01-01'].map(date=>({date}));
  const saved={center:{'2025-12-31':0},report:{'2025-12-29':500}};
  const utc=Date.parse('2025-12-31T23:00:00Z');
  assert.equal(receiptStatus(days,saved,utc-1).afterEight,false);
  assert.deepEqual(receiptStatus(days,saved,utc),{date:'2025-12-31',afterEight:true,center:0,report:null,
    latestCenter:'2025-12-31',latestReport:'2025-12-29',missing:['2025-12-30']});
});

const date='2026-11-01';
const base={rates:[],expenses:[],center:{},report:{}};
const rate={kind:'rate',id:'001',from:date,unitMargin:2000,parcel:500};
const day={date,amount:6000,quantity:2,items:[{vendorItemId:'001',amount:6000,quantity:2,channel:'seller'}]};

test('마진 적용일과 음수 판매를 계산하고 미입력과 0원을 구분한다',()=>{
  const next='2026-11-02';
  const settings=adjust(adjust(base,rate),{...rate,from:next,unitMargin:2500});
  const ret={date:next,amount:-3000,quantity:-1,items:[{...day.items[0],channel:'growth',quantity:-1,amount:-3000}]};
  const result=priceDays([day,ret],{...settings,center:{[date]:800},report:{[date]:0,'2026-11-03':200}});
  assert.equal(result[0].margin-result[0].center,3200);
  assert.equal(result[0].report,0);
  assert.equal(result[0].parcel,1000);
  assert.equal(result[1].margin,-2500);
  assert.equal(result[1].parcel,0);
  assert.equal(result[1].center,null);
  assert.equal(result[2].margin,null);
  assert.equal(result[2].amount,null);
  assert.equal(priceDays([day],base)[0].margin,null);
  const unpriced={...day,quantity:3,amount:9000,items:[...day.items,{vendorItemId:'2',quantity:1,amount:3000}]};
  assert.equal(priceDays([unpriced],settings)[0].margin,null);
});

test('광고비 중복 비용을 막고 월별 항목을 교체한다',async()=>{
  const change={kind:'expense',month:'2026-11',category:'월세',amount:1000};
  const settings=adjust(adjust(base,change),{...change,amount:0});
  assert.equal(settings.expenses.length,1);
  assert.equal(settings.expenses[0].amount,0);
  assert.throws(()=>adjust(base,{...change,category:'광고비'}));
  assert.throws(()=>adjust(base,{...rate,from:'2026-02-29'}));
  await assert.rejects(previewFile(Buffer.from(JSON.stringify([rate,rate])),'rates',base,date));
});
