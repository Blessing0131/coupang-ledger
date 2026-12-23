import {test} from "node:test";
import assert from "node:assert/strict";
import {dailyTarget,viewerPath,readSignedLedger} from "../lib/pc-viewer.ts";

test("PC 장부 기본 주소, 월 선택과 로그인 후 이동",()=>{
  assert.equal(dailyTarget(new URLSearchParams()),"/pc-ledger/");
  for(const year of [2026,2027,2028]) for(let i=1;i<=12;i++){
    const month=year+"-"+String(i).padStart(2,"0");
    assert.equal(dailyTarget(new URLSearchParams({month})),viewerPath(month));
    assert.equal(viewerPath(month),"/pc-ledger/?month="+month);
  }
  for(const q of ["view=orders&month=2026-11","day=2026-11-01","month=2025-12","month=2027-00","month=2027-13","month=2026-13"]){
    assert.equal(dailyTarget(new URLSearchParams(q)),null);
  }
  assert.equal(viewerPath("https://example.org"),"/pc-ledger/");
});
test("Workers 호환 조회에서 이동 응답은 따라가지 않고 상태 200만 읽는다",async(t)=>{
  const target=new URL("https://example.test/file");
  for(const status of [200,206,302,403,503]){
    const mock=t.mock.method(globalThis,"fetch",async(url: URL,init: RequestInit)=>{
      assert.equal(url,target);
      assert.equal(init.redirect,"manual");
      assert.equal(init.cache,"no-store");
      return new Response("file",{status,headers:{location:"https://example.org"}});
    });
    assert.equal(await readSignedLedger(target),status===200?"file":null);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});
