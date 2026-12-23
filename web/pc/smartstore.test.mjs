import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startLedger} from './server.mjs';
import {openStore} from './store.mjs';
import {smartDay,smartSummary} from './smartstore.mjs';

const date='2027-01-02',head='결제일,상품주문번호,상품번호,순수량,순매출';
const row=date+',000012345,11,2,24000';
const file=head+'\n'+row+'\n'+date+',12346,22,0,0';
test('정해진 열, 단일 결제일, 고유 상품주문번호와 원 단위 금액 검증',()=>{
 const result=smartDay(file,date,false);
 assert.equal(result.amount,24000);
 assert.equal(result.quantity,2);
 assert.equal(result.items[0].line,'000012345');
 for(const invalid of [file+'\n'+row,file.replace('상품번호','고객명'),file.replace('24000','1e4'),
   file+'\n2027-01-01,12347,22,1,400',file.replace('24000','-30')]){
   assert.throws(()=>smartDay(invalid,date,false));
 }
 assert.throws(()=>smartDay(file,'2027-01-01',false));
});

test('별도 PC 장부 저장, 반복·정정·누락 방지, 비공개 합계와 백업 검증',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'smart-test-'));
 const db=join(folder,'daily.sqlite3');
 const app=await startLedger({file:db,downloadsFolder:folder,now:()=>Date.parse(date)});
 t.after(async()=>{await app.close();rmSync(folder,{force:true,recursive:true});});
 const state=async()=>await (await fetch(app.url+'/api/state')).json();
 const {token}=await state();
 const post=async (path,body)=>fetch(app.url+'/api/'+path,{method:'POST',
    headers:{origin:app.url,'x-ledger-token':token,'content-type':'application/json'},body:JSON.stringify(body)});
 const preview=(text,share=false)=>post('smart-preview',{text,share});
 const apply=async (text,share=false)=>{
   const response=await preview(text,share);
   assert.equal(response.status,200);
   const {id}=await response.json();
   return post('save',{id});
 };
 await apply(file);
 assert.deepEqual(smartSummary(folder,true),[]);
 await apply(file);
 const stale=await (await preview(file.replace('24000','21000'))).json();
 assert.equal((await apply(file.replace('2,24000','1,12000'),true)).status,200);
 assert.equal((await post('save',{id:stale.id})).status,409);
 assert.equal((await preview(head+'\n'+row)).status,400);
 assert.equal((await preview(file.replaceAll(date,'2027-01-01'))).status,400);
 assert.deepEqual((await state()).days,[]);
 assert.deepEqual(smartSummary(folder,true),[{date,amount:12000,quantity:1}]);
 const backup=await (await post('smart-backup',{})).json();
 assert.ok(existsSync(backup.path));
 const copy=openStore(backup.path,{demo:true});
 try{assert.equal(copy.list().length,1);assert.equal(copy.get(date).amount,12000);}finally{copy.close();}
});
