import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {adjust,applyManual,priceDays,previewFile} from './ledger.mjs';
import {startLedger} from './server.mjs';

const date='2026-01-06';
const base={rates:[],expenses:[],center:{},report:{}};
const sale={date,amount:30000,quantity:2,items:[]};
const input={kind:'manual',date,basis:'wing',amount:8500,parcel:0,ad:null};
const reset={...input,amount:null};

test('하루 마진은 원본에 더하지 않고 음수와 0원을 유지하며 주문 마진과 분리한다',()=>{
  const original=[{...sale,margin:1200,workbookMargin:true,order:{...sale,margin:300}}];
  const settings=adjust(adjust(base,{...input,amount:-200}),{...input,basis:'order',amount:0,ad:0});
  const [day]=applyManual(original,settings.manual);
  assert.equal(day.margin,-200);
  assert.equal(day.automaticMargin,1200);
  assert.equal(day.workbookMargin,false);
  assert.equal(day.manualAd,0);
  assert.equal(day.order.margin,0);
  assert.equal(original[0].order.margin,300);
  const restored=adjust(settings,reset);
  const [result]=applyManual(original,restored.manual);
  assert.equal(result.order.margin,0);
  assert.equal(result.margin,1200);
  assert.equal(result.workbookMargin,true);
  assert.equal(result.manualAd,undefined);
  assert.deepEqual(adjust(restored,{...reset,basis:'order'}).manual,{});
});

test('수기 마진만 등록해도 판매 수량과 매출이 생기지 않으며 원복하면 사라진다',()=>{
  const settings=adjust(base,input);
  const [day]=applyManual([],settings.manual);
  assert.equal(day.margin,8500);
  assert.equal(day.amount,null);
  assert.equal(day.quantity,null);
  assert.deepEqual(applyManual([],adjust(settings,reset).manual),[]);
  for(const patch of [{date:'2026-01-32'},{basis:'unknown'},{amount:1.5},{amount:''},{ad:-1},{ad:undefined},{amount:null,parcel:500}])
    assert.throws(()=>adjust(base,{...input,...patch}));
});

test('파일 수신과 지정 마진 변경 후에도 직접 입력 우선, 해제하면 최신 계산으로 복원',async()=>{
  const raw=[{...sale,items:[{vendorItemId:'001',amount:30000,quantity:2,channel:'seller'}]}];
  let config=adjust(base,{...input,parcel:500,ad:200});
  const csv=Buffer.from('날짜,집행 광고비(원)\n2026-01-06,800');
  config=(await previewFile(csv,'center',config,date)).config;
  config=adjust(config,{kind:'rate',from:date,id:'001',unitMargin:1500,parcel:100});
  const rawLedger=priceDays(raw,config);
  const [day]=applyManual(rawLedger,config.manual);
  assert.deepEqual([day.margin,day.parcel,day.manualAd],[8500,500,200]);
  const [restored]=applyManual(rawLedger,adjust(config,reset).manual);
  assert.deepEqual([restored.margin,restored.parcel,restored.center],[3000,200,800]);
});

test('보관 장부 수기 수정, 중복 저장, 재시작, 월세와 수기값 개별 원복',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ledger-manual-'));
  const historyFile=join(dir,'history.json');
  const expense={category:'월세',month:'2026-01',amount:120000};
  writeFileSync(historyFile,JSON.stringify({...base,version:1,orders:[],sales:[sale],archiveAds:{[date]:1200},
    expenses:[expense],workbook:{}}));
  const options={file:join(dir,'test.sqlite3'),downloadsFolder:dir,historyFile,now:()=>Date.parse('2026-02-01')};
  let app=await startLedger(options);
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
  const state=async()=> (await fetch(app.url+'/api/state')).json();
  const post=async(data,row,expected=200)=>{
    const r=await fetch(app.url+'/api/adjust',{method:'POST',body:JSON.stringify({...row,revision:data.revision}),
      headers:{origin:app.url,'x-ledger-token':data.token,'content-type':'application/json'}});
    assert.equal(r.status,expected);
    return r.json();
  };
  const first=await state();
  await post(first,{...input,date:'2026-02-02'},400);
  await post(first,{...input,basis:'order'},400);
  const next=await post(first,input);
  await post(first,input,409);
  assert.equal((await post(next,input)).revision,next.revision);
  await post(next,{...expense,kind:'expense',amount:0});
  await app.close();
  app=await startLedger(options);
  const saved=await state();
  assert.equal(saved.ledger[0].margin,8500);
  assert.equal(saved.ledger[0].archiveAd,1200);
  assert.equal(saved.expenses.length,1);
  assert.equal(saved.expenses[0].original,120000);
  assert.equal(saved.expenses[0].amount,0);
  assert.deepEqual(saved.days,[]);
  const restored=await post(saved,{...expense,kind:'expense',amount:null,reset:true});
  assert.deepEqual(restored.expenses,[expense]);
  assert.equal(restored.ledger[0].margin,8500);
  assert.deepEqual((await post(restored,reset)).ledger,first.ledger);
});
