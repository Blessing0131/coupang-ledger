import test from 'node:test';
import assert from 'node:assert/strict';
import {naverDay,naverMonth,naverTotals} from './public/naver-math.js';

// 가상 자료. smartView가 돌려주는 하루 모양만 흉내 낸다.
const day=(date,v={})=>({date,quantity:2,amount:30000,goods:10000,fee:1500,shipping:3000,ad:2000,extra:0,list:[],...v});

test('비용을 모두 알면 판매 마진과 광고 차감 마진을 계산한다',()=>{
  const d=naverDay(day('2026-12-01'));
  assert.equal(d.margin,30000-10000-1500-3000);
  assert.equal(d.net,d.margin-2000);
  assert.deepEqual(d.missing,[]);
});

test('모르는 비용은 0원으로 채우지 않는다',()=>{
  const d=naverDay(day('2026-12-02',{goods:null,fee:null,shipping:null,ad:null}));
  assert.equal(d.margin,null);
  assert.equal(d.net,null);
  assert.deepEqual(d.missing,['goods','fee','shipping']);
  assert.ok(d.notes.includes('매입원가·수수료·택배비 미입력'));
  assert.ok(d.notes.includes('광고비 미입력'));
});

test('판매가 없는 날은 택배비를 비워도 0원으로 보고, 광고비는 따로 묻는다',()=>{
  const d=naverDay(day('2026-12-03',{quantity:0,amount:0,goods:0,fee:0,shipping:null,ad:null}));
  assert.equal(d.margin,0);
  assert.equal(d.net,null);
});

test('조회 실패·구매확정 전·주문 변경을 안내한다',()=>{
  const d=naverDay(day('2026-12-04',{open:true,review:true,estimatedFee:true}),true);
  for(const note of ['최근 조회 실패 · 이전 자료','구매확정 전 주문 · 반품되면 줄어듦','취소·반품 또는 옵션 확인','수수료는 네이버 예상값'])
    assert.ok(d.notes.includes(note),note);
});

test('주·월 합계는 하루라도 모르면 마진을 비우고, 아는 날의 부분 합계를 따로 준다',()=>{
  const days=[naverDay(day('2026-12-01')),naverDay(day('2026-12-02',{goods:null,ad:null}))];
  const t=naverTotals(days);
  assert.equal(t.quantity,4);
  assert.equal(t.amount,60000);
  assert.equal(t.margin,null);
  assert.equal(t.net,null);
  assert.equal(t.ad,2000);
  assert.equal(t.missingAd,1);
  assert.equal(t.missingMargin,1);
  assert.equal(t.pricedMargin,15500);
  assert.equal(t.pricedCount,1);
  assert.equal(naverTotals([]).amount,null);
});

test('보이는 달의 오늘까지 결제일만 날짜순으로 고른다',()=>{
  const days=[day('2026-12-24'),day('2026-11-30'),day('2026-12-22'),day('2026-12-01')];
  const month=naverMonth(days,'2026-12','2026-12-23',['2026-12-22']);
  assert.deepEqual(month.map(d=>d.date),['2026-12-01','2026-12-22']);
  assert.ok(month[1].notes.includes('최근 조회 실패 · 이전 자료'));
});

test('쿠팡+네이버 하루 합계는 자료가 있는 판매처만 더하고, 모르는 마진·광고비는 비운다',async()=>{
 const {combinedDay}=await import('./public/naver-math.js');
 const cp={quantity:3,amount:50000,margin:12000,ad:4000,salesCount:1,adCount:1,missingAd:0};
 const nv=naverDay(day('2026-12-01'));
 const both=combinedDay('2026-12-01',cp,nv);
 assert.equal(both.quantity,5);
 assert.equal(both.amount,80000);
 assert.equal(both.margin,12000+nv.margin);
 assert.equal(both.ad,6000);
 assert.equal(both.net,both.margin-6000);
 const cpOnly=combinedDay('2026-12-02',cp,null);
 assert.equal(cpOnly.amount,50000);
 assert.ok(cpOnly.notes.includes('네이버 자료 없음'));
 const unknown=combinedDay('2026-12-03',{...cp,missingAd:1,adCount:0,ad:null},naverDay(day('2026-12-03',{goods:null})));
 assert.equal(unknown.amount,80000);
 assert.equal(unknown.margin,null);
 assert.equal(unknown.ad,null);
 assert.equal(unknown.net,null);
 assert.ok(unknown.notes.includes('쿠팡 광고비 대기'));
 assert.ok(unknown.notes.includes('네이버 매입원가 미입력'));
 assert.equal(combinedDay('2026-12-04',null,null),null);
 const totals=naverTotals([both,cpOnly]);
 assert.equal(totals.amount,130000);
});

test('엑셀에서 붙여 넣은 원가는 제목·쉼표·원을 읽고 모르는 번호는 알려 준다',async()=>{
 const {parseUnitCosts}=await import('./public/naver-math.js');
 const products=[{id:'100/7'},{id:'200'}];
 assert.deepEqual(parseUnitCosts('상품번호\t옵션번호\t원가\n100\t7\t6,000원\n200\t\t0\t2026-12-01\n',products),
  {rows:[{id:'100/7',price:6000,from:null},{id:'200',price:0,from:'2026-12-01'}],errors:[]});
 assert.deepEqual(parseUnitCosts('100/7,6500',products).rows,[{id:'100/7',price:6500,from:null}]);
 const bad=parseUnitCosts('999,1,5000\n100,7,\n100,7,-5\n200,,100,12월1일',products);
 assert.equal(bad.rows.length,0);
 assert.equal(bad.errors.length,4);
});
