import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyChart } from './verify-receipt.mjs';

const csv = Buffer.from('DateTime,집행 광고비 (원),광고 전환 매출 (원)\n2026-12-31 00:00:00,123,555\n2027-01-01 00:00:00,0,789');
const input = {now:Date.parse('2027-01-01T23:05:00Z'),start:'2026-12-31',total:123,yesterday:0};

test('한국 시간 전날이 새해 첫날이고 집행액이 0원이어도 수신 가능',async()=>{
  const result=await verifyChart(csv,input);
  assert.equal(result.date,'2027-01-01');
  assert.equal(result.amount,0);
  assert.equal(result.count,2);
});

test('기간, 합계, 전날 금액이 화면과 다르거나 하루 한 줄만 있으면 수신 중단',async()=>{
  for (const change of [{start:'2027-01-01'},{total:124},{yesterday:789},{now:input.now+86400000}]) {
    await assert.rejects(verifyChart(csv,{...input,...change}),/화면/);
  }
  await assert.rejects(verifyChart(Buffer.from('DateTime,집행 광고비\n2027-01-01 00:00:00,0'),
    {...input,start:'2027-01-01',total:0}),/화면/);
});
