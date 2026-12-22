import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setConfirmedAds,monthTotals,totals,weeks} from '../public/pc-ledger/math.mjs';

test('월 확정액은 완전한 판매 월에만 적용하고 주별 미입력을 0으로 바꾸지 않는다',()=>{
  const days=Array.from({length:30},(_,i)=>({date:'2026-04-'+String(i+1).padStart(2,'0'),
    margin:10000,ad:i===0?null:100,amount:26000,quantity:1}));
  const fees=[{category:'택배비',amount:5000},{category:'월세',amount:10000}];
  setConfirmedAds([['2026-04',4000]]);
  assert.equal(monthTotals('2026-04',days,fees).final,281000);
  assert.equal(monthTotals('2026-04',days.slice(0,29),fees).final,null);
  assert.equal(totals(days.slice(0,7)).net,null);
  assert.deepEqual(weeks(4,2026)[0],[null,null,1,2,3,4,5]);
  setConfirmedAds([]);
  assert.equal(monthTotals('2026-04',days,fees).final,null);
  days[0].ad=0;
  assert.equal(monthTotals('2026-04',days,fees).final,282100);
  days[1].margin=null;
  assert.equal(monthTotals('2026-04',days,fees).final,null);
});

test('연도별 달력과 월 확정액을 분리하고 직접 입력한 택배비를 한 번만 차감한다',()=>{
  assert.deepEqual(weeks(1,2027)[0],[null,null,null,null,1,2,3]);
  assert.equal(weeks(2,2027).flat().filter(Boolean).length,28);
  assert.equal(weeks(2,2028).flat().filter(Boolean).length,29);
  const days=Array.from({length:31},(_,i)=>({date:'2027-01-'+String(i+1).padStart(2,'0'),
    margin:10000,ad:0,amount:23000,quantity:1,items:[{channel:'seller',quantity:1}]}));
  setConfirmedAds([['2026-01',100],['2027-01',2000]]);
  const result=amount=>monthTotals('2027-01',days,[{category:'택배비',amount}]);
  assert.equal(monthTotals('2027-01',days,[]).missingParcel,true);
  assert.equal(result(0).missingParcel,false);
  assert.equal(result(0).final,308000);
  assert.equal(result(5000).final,303000);
  setConfirmedAds([]);
});

test('누락된 30일을 확정으로 오인하지 않고 확인한 금액만 합산한다',()=>{
 const days=Array.from({length:29},(_,i)=>({date:'2026-04-'+String(i+1).padStart(2,'0'),margin:10000,amount:25000,quantity:1,ad:100}));
 const fees=[{category:'택배비',amount:5000},{category:'월세',amount:10000}];
 setConfirmedAds([['2026-04',4000]]);
 const t=monthTotals('2026-04',days,fees,'2026-05-01');
 assert.equal(t.final,null);
 assert.equal(t.estimate,272100);
 assert.deepEqual(t.warnings,['판매 자료 30일 누락']);
 setConfirmedAds([]);
});

test('월초에는 어제까지 확인하고 0원, 연도 경계, 미입력과 일부 원가 누락을 구분한다',()=>{
 const days=[{date:'2027-01-01',amount:0,margin:0,quantity:0,ad:0},
  {date:'2027-01-03',amount:20000,margin:10000,quantity:1,ad:null,items:[{channel:'seller',quantity:1}]},
  {date:'2027-01-04',amount:15000,margin:null,quantity:2,ad:500,items:[{margin:3000,quantity:1},{margin:null,quantity:1}]}];
 const t=monthTotals('2027-01',days,[],'2027-01-05',['월세']);
 assert.equal(t.estimate,12500);
 assert.deepEqual(t.warnings,['판매 자료 2일 누락','광고비 3일 입력 누락','판매 마진 4일 입력 누락','월세 입력 누락','택배비 입력 누락']);
 assert.equal(monthTotals('2027-01',[],[],'2027-01-01').estimate,null);
 assert.equal(monthTotals('2027-01',days.slice(0,1),[{category:'월세',amount:0}],'2027-01-02',['월세']).estimate,0);
});
