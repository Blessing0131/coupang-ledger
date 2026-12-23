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
