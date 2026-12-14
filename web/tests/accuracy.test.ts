import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSnapshot, type RawLedger } from "../lib/ledger-core.ts";

const order = {order_id:"1", vendor_item_id:"2", ordered_at:"2026-11-30", quantity:1, order_amount:10000};
const claim = {...order, receipt_id:"5", claim_status:"RETURNS_COMPLETED"};
const original = {...order, product_name:"상품", sale_key:"a", sale_type:"SALE", recognition_date:"2026-11-30", quantity:2, settlement_amount:20000};
const refund = {...original, sale_key:"b", sale_type:"REFUND", recognition_date:"2026-12-01", quantity:-1, settlement_amount:-10000};
const raw: RawLedger = {orders:[order,order],claims:[claim],sales:[original,refund],payouts:[],expenses:[],sync_runs:[],
  product_costs:[{vendor_item_id:"2",effective_from:"2026-11-30",unit_cost:3000},{vendor_item_id:"2",effective_from:"2026-12-01",unit_cost:5500}]};
const build = (data=raw) => buildSnapshot(data, {today:"2026-12-03",mode:"live",keyExpiresOn:null}) as any;
test("분할 배송에서 완료 반품은 한 번만 차감",()=>{
  assert.equal(build().summaries["2026-11"].orderNet,10000);
  assert.equal(build().daily["2026-11"][29].orders,10000);
  assert.equal(build({...raw,claims:[claim,{...claim,receipt_id:"6",quantity:3}]}).summaries["2026-11"].orderNet,0);
});
test("판매 원가 변경과 월경계 환입",()=>{
  assert.equal(build().summaries["2026-11"].profit,14000);
  assert.equal(build().summaries["2026-12"].profit,-7000);
  assert.equal(build({...raw,product_costs:raw.product_costs.slice(1)}).products["2026-12"][0].profit,null);
});
test("같은 날 두 환불",()=>{
  const sales = [original,{...refund,settlement_amount:-4000},{...refund,sale_key:"c",settlement_amount:-6500}];
  assert.equal(build({...raw,sales}).summaries["2026-12"].settlement,-10500);
  assert.equal(build({...raw,sales}).summaries["2026-12"].profit,-4500);
});

test("일부 실패·업로드 실패·기간 재수집은 마지막 전체 성공을 바꾸지 않는다",()=>{
  const sync_runs = [{},{upload:"failed" as const},{replay:true},{}].map((counts_json,i)=>{
    const stamp="2026-12-0"+(i+1)+"T00:00:00Z";
    return {mode:"live",started_at:stamp,finished_at:stamp,status:i===3?"partial":"success",error:null,counts_json};
  });
  const snapshot=build({...raw,sync_runs});
  assert.equal(snapshot.lastSync,"2026-12-01T00:00:00Z");
  assert.match(snapshot.warnings[0],/일부 수집 실패/);
});

test("배송별 단가가 다르면 원 배송번호를 먼저 사용한다",()=>{
  const orders=[{...order,shipment_box_id:"10"},{...order,shipment_box_id:"20",order_amount:16000}];
  const claims=[{...claim,shipment_quantities:'{"20":1}'}];
  assert.equal(build({...raw,orders,claims}).summaries["2026-11"].orderNet,10000);
});
