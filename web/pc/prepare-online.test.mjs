import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {project,stage} from './prepare-online.mjs';

const item={vendorItemId:'9',channel:'seller',quantity:1,amount:25000,margin:7500,unitMargin:7500,name:'예시',address:'private'};
const day={date:'2026-08-01',amount:25000,quantity:1,margin:7500,items:[item],parcel:2700,
  order:{phone:'private'},source:'private.xlsx',center:0,report:123,archiveAd:222};
const sample=(...ledger)=>({ledger,rates:[],expenses:[{month:'2026-08',category:'택배비',amount:123,memo:'private'}]});
test('조회용 파일은 입력한 0원과 미입력을 구분하고 원본 주문, 메모, 파일명을 제외한다',()=>{
  const data=project(sample(day,{...day,date:'2026-08-02',center:null,report:null,archiveAd:null}));
  assert.equal(JSON.stringify(data).includes('private'),false);
  assert.deepEqual(data.rows.map(d=>d.ad),[0,null]);
  assert.equal(data.expenses[0].amount,123);
  assert.equal(data.rows[0].parcel,2700);
});
test('수기 마진·월 비용과 음수 반품 내역을 보존한다',()=>{
  const refund={...item,quantity:-1,amount:-25000,margin:-7500};
  const d=project(sample({...day,items:[refund],amount:-25000,quantity:-1,manualMargin:true,margin:-6000,manualAd:55})).rows[0];
  assert.deepEqual([d.margin,d.items[0].amount,d.ad,d.manual],[-6000,-25000,55,true]);
});
test('날짜 중복, 합계 오류, 연락처, 광고만 있는 날짜를 차단한다',()=>{
  assert.throws(()=>project(sample(day,day)));
  for(const diff of [{amount:999},{quantity:2},{margin:500},{amount:null},{items:[{...item,name:'010-1234-5678'}]}]){
    assert.throws(()=>project(sample({...day,...diff})));
  }
});
test('같은 자료로 다시 준비해도 파일이 늘어나지 않는다',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ledger-out-'));
  try{
    const data=project(sample(day));
    const {target}=stage(dir,data);
    assert.equal(stage(dir,data).changed,false);
    assert.equal(stage(dir,project(sample({...day,center:90}))).changed,true);
    assert.equal(JSON.parse(readFileSync(target,'utf8')).rows[0].ad,90);
    assert.deepEqual(readdirSync(join(dir,'온라인준비')),['ledger.json']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
