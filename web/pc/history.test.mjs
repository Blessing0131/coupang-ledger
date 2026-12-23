import test from 'node:test';
import assert from 'node:assert/strict';
import {historyView,readHistory} from './history.mjs';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const date='2026-01-06';
const item={vendorItemId:'100',quantity:2,amount:30000,channel:'seller',name:'상품'};
const day={date,quantity:2,amount:30000,items:[item]};
const rate={id:'100',from:'2026-01-01',unitMargin:3000,parcel:500};
const bill={month:'2026-01',category:'월세',amount:100};
const history={version:1,sales:[day],orders:[{...day,items:[{...item,amount:28000}],amount:28000}],
  rates:[rate],expenses:[bill],archiveAds:{[date]:0},center:{},workbook:{}};
const config={center:{},report:{},rates:[],expenses:[]};

test('보관 매출, 주문 잠정과 미등록 광고비를 구분하고 실제 0원을 유지한다',()=>{
  const {ledger}=historyView(history,[],config);
  assert.equal(ledger.length,1);
  assert.equal(ledger[0].archiveAd,0);
  assert.equal(ledger[0].center,null);
  assert.equal(ledger[0].amount,30000);
  assert.equal(ledger[0].order.amount,28000);
  assert.equal(ledger[0].margin,7000);
  assert.equal(ledger[0].order.margin,7000);
  const [only]=historyView({...history,sales:[],archiveAds:{}},[],config).ledger;
  assert.equal(only.amount,null);
  assert.equal(only.margin,null);
  assert.equal(only.order.amount,28000);
});

test('새 PC 자료는 같은 날짜·항목의 보관값을 대체하고 일별 마진을 다시 계산한다',()=>{
  const {ledger,rates,expenses}=historyView(history,[{...day,amount:20000,items:[{...item,amount:20000}]}],
    {...config,center:{[date]:100},rates:[{...rate,unitMargin:5000}],expenses:[{...bill,amount:500}]});
  assert.equal(ledger.length,1);
  assert.equal(ledger[0].amount,20000);
  assert.equal(ledger[0].margin,11000);
  assert.equal(ledger[0].order.margin,11000);
  assert.equal(ledger[0].center,100);
  assert.equal(rates.length,1);
  assert.deepEqual(expenses,[{...bill,amount:500}]);
  assert.equal(history.rates[0].unitMargin,3000);
});

test('옵션 없는 날은 매출까지 같은 엑셀만 인정하며 모르는 마진은 비운다',()=>{
  for(const revenue of [30000,15000]){
    const sales=[{...day,items:[],workbookMarginArchive:{revenue,margin:4500}}];
    const [row]=historyView({...history,sales},[],config).ledger;
    assert.equal(row.margin,revenue===30000?4500:null);
  }
});

test('보관 파일이 없으면 기존 동작을 유지하고 중복 날짜는 거부한다',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ledger-archive-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'history.json');
  assert.equal(readHistory(path),null);
  writeFileSync(path,JSON.stringify(history));
  assert.equal(readHistory(path).rates.length,1);
  writeFileSync(path,JSON.stringify({...history,sales:[day,day]}));
  assert.throws(()=>readHistory(path));
});

test('과거부터 판매자배송의 포함 택배비를 적힌 금액만큼 복원하고 원본과 수기 마진을 보존한다',async()=>{
  const {applyManual}=await import('./ledger.mjs');
  const {project}=await import('./prepare-online.mjs');
  const saved={...history,rates:[{...rate,unitMargin:7300,parcel:2700}]};
  const sale=(date,channel,quantity=1)=>({date,quantity,amount:15000*quantity,
    items:[{...item,channel,quantity,amount:15000*quantity}]});
  const days=[sale('2026-11-30','growth'),sale('2026-12-31','seller',-1),sale('2027-01-01','seller')];
  const view=historyView(saved,days,config);
  assert.deepEqual(view.ledger.map(d=>[d.margin,d.parcel]),[[20000,0],[7300,0],[-10000,0],[10000,0]]);
  assert.deepEqual(historyView(saved,days,config),view);
  assert.equal(saved.rates[0].unitMargin,7300);
  const manual=applyManual(view.ledger,{[date]:{wing:{amount:8000,parcel:2700}}});
  assert.equal(manual[0].margin,8000);
  assert.equal(manual[0].automaticMargin,20000);
  const copy=project({...view,ledger:manual});
  assert.deepEqual(copy.rows.map(d=>d.margin),[8000,7300,-10000,10000]);
  assert.equal(copy.rates[0].sellerUnitMargin,10000);
  const other=historyView(saved,[sale('2027-02-01','seller')],{...config,
    rates:[{...rate,from:'2027-02-01',unitMargin:4200,parcel:0}]});
  assert.equal(other.ledger.at(-1).margin,4200);
});
