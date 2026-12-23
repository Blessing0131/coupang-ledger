import { test } from "node:test";
import assert from "node:assert/strict";
import { closeMonth, type ClosingInput } from "../lib/closing.ts";
import { salesMonthDays } from "../lib/daily-sales.ts";

const day = "2026-11-01";
const seller = {order_id:"11",source:"api",ordered_at:day,quantity:1,order_amount:10000,vendor_item_id:"1"};
const growth = {...seller,source:"rocket_growth_api",order_id:"12",vendor_item_id:"2",order_amount:8000};
function sample():ClosingInput {
  const days = salesMonthDays("2026-11",[]);
  for(const d of days) Object.assign(d,{wingSales:0,wingSource:"wing_products",wingItems:[],advertisingSpend:0});
  days[0].wingSales=18000;
  days[0].advertisingSpend=900;
  days[0].wingItems=[{name:"A",channel:"seller",vendorItemId:"1",amount:10000,quantity:1},
    {name:"B",channel:"growth",vendorItemId:"2",amount:8000,quantity:1}];
  return {days,rates:[],rules:["1","2"].map(id=>({vendor_item_id:id,fee_pct:10,packing_won:100,
    logistics_won:500,effective_from:day,vat_excluded:false})),raw:{
    orders:[seller,growth],claims:[],sales:[{...seller,recognition_date:day,product_name:"A",settlement_amount:8900,
    sale_amount:10000,service_fee:1100}],payouts:[],sync_runs:[],expenses:[{expense_date:day,category:"광고비",amount:900}],
    product_costs:["1","2"].map(id=>({vendor_item_id:id,effective_from:day,unit_cost:3000}))}};
}
const run = (input:ClosingInput)=>closeMonth("2026-11","2026-12-13",input);
test("30일 두 배송방식 · 정산 수수료와 수기 광고를 다시 빼지 않는다",()=>{
  const result=run(sample());
  assert.deepEqual(result.totals.map(t=>[t.absolute,t.margin,t.settlement]),[[0,5300,8900],[0,3520,null]]);
  assert.equal(result.manualAds,true);
  assert.equal(result.afterAds,17100);
  assert.equal(result.afterMargin,7920);
});
test("상쇄와 누락 · 주문으로 Wing을 대체하지 않는다",()=>{
  const input=sample();
  input.days[0].wingItems![0].amount-=500;
  input.days[0].wingItems![1].amount+=500;
  const result=run(input);
  assert.deepEqual(result.totals.map(t=>t.diff),[-500,500]);
  assert.equal(result.daily[0].parts[0].lines[0].matches[0].order_id,"11");
  input.days[1].wingSales=null;
  input.days[1].advertisingSpend=null;
  assert.equal(run(input).totals[0].absolute,null);
  assert.equal(run(input).afterMargin,null);
  assert.throws(()=>closeMonth("2026-11","2026-11-30",input));
});
test("필수 비용 또는 원가가 없으면 마진 미확정",()=>{
  const input=sample();
  input.rules[1].logistics_won=null;
  input.raw.product_costs.shift();
  assert.deepEqual(run(input).totals.map(t=>t.margin),[null,null]);
});

import { compareEntries } from "../lib/compare.ts";
test("거래 대조 · 같은 주문의 환불 두 건과 상쇄되는 차이",()=>{
  const rows = [-4000,-6500].map(amount=>({day,channel:"판매자배송",order:"11",option:"1",amount}));
  const wing = (amount:number)=>[day,"판매자배송",11,1,amount].join("\t");
  assert.equal(compareEntries(rows,wing(-6500)+"\n"+wing(-4000),"2026-11").absolute,0);
  assert.equal(compareEntries(rows,wing(-6000)+"\n"+wing(-4500),"2026-11").differences.length,4);
  assert.throws(()=>compareEntries(rows,wing(-6500),"2026-10"));
});

import { missingCoverage } from "../lib/closing.ts";
test("월 마감 시 일부 재수집으로 실패 구간을 숨기지 않는다",()=>{
  const sections={orders:{status:"success" as const,attempt:[day,day] as [string,string],
    coverage:[[day,"2026-11-30"]] as [string,string][],failed:[["2026-11-20","2026-11-21"]] as [string,string][]}};
  assert.ok(missingCoverage(sections,day,"2026-11-30").includes("판매자배송 주문"));
  sections.orders.failed=[];
  assert.ok(!missingCoverage(sections,day,"2026-11-30").includes("판매자배송 주문"));
});

import {pcClosingMonth} from "../lib/pc-closing.ts";
test("PC 수기 0원, 월 확정액 한 번 차감, 하루 누락 시 확정 보류",()=>{
  const rows=sample().days.map(d=>({date:d.date,amount:d.wingSales!,quantity:0,ad:0,adSource:"manualAd" as const,items:[]}));
  const apply=()=>run({...sample(),...pcClosingMonth("2026-11",{updatedAt:"2026-12-01",data:{rows},confirmations:[["2026-11",1200]]})});
  assert.equal(apply().daily[0].ads,0);
  assert.equal(apply().afterAds,16800);
  rows.pop();
  assert.equal(apply().afterAds,null);
  rows.push(rows[0]);
  assert.throws(apply);
});

test("통화 서식과 상쇄 차이, 미확인 환불 묶음은 금액을 임의 연결하지 않는다",()=>{
 const row={day,channel:"판매자배송",order:"110",option:"2",amount:10000};
 const line=(id:string,a:string)=>[day,"판매자배송",id,"2",a].join("\t");
 const result=compareEntries([row,{...row,order:"111",amount:5000}],line("110","9,800")+"\n"+line("111","5,200"),"2026-11");
 assert.equal(result.delta,0);
 assert.equal(result.outstanding,400);
 assert.equal(result.issues.length,2);
 assert.equal(result.issues[0].delta,-200);
 const ambiguous=compareEntries([{...row,amount:-4000},{...row,amount:-6500}],line("110","-6000")+"\n"+line("110","-4500"),"2026-11");
 assert.equal(ambiguous.issues.length,1);
 assert.equal(ambiguous.issues[0].reason,"복수 거래 · 원본 식별 필요");
 assert.equal(ambiguous.outstanding,21000);
 assert.throws(()=>compareEntries([row],line("110","02,20"),"2026-11"));
});
