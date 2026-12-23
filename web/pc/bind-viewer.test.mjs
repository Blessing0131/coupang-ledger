import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createBinding} from './bind-viewer.mjs';

const config={SUPABASE_URL:'https://test.supabase.co/rest/v1/',SUPABASE_SECRET_KEY:'never-return-this'};
const local={data:{rows:[{date:'2026-12-01',quantity:3}]},confirmations:[]};
const owner={id:'00000000-0000-0000-0000-000000000111',email_confirmed_at:'2026-12-01'};
function mock({users=[owner],isPublic=false,wrong=false}={}){
  return async (url,opts)=>{
    const req=new URL(url);
    assert.equal(req.origin,'https://test.supabase.co');
    assert.equal(opts.redirect,'error');
    if(req.pathname.endsWith('/admin/users'))return Response.json({users});
    if(req.pathname.includes('/bucket/'))return Response.json({id:'pc-ledger-private',public:isPublic});
    assert.equal(req.pathname,'/storage/v1/object/sign/pc-ledger-private/snapshots/ledger-2026.json');
    if(opts.method==='POST'){
      assert.equal(JSON.parse(opts.body).expiresIn,31536000);
      return Response.json({signedURL:req.pathname.slice('/storage/v1'.length)+'?token=test'});
    }
    assert.equal(opts.headers,undefined);
    return Response.json({version:1,...local,confirmations:wrong?[['2026-04',12]]:[]});
  };
}
test('조회 권한은 확인된 계정과 고정 파일 하나에만 연결하고 수집기 키를 제외한다',async()=>{
  const b=await createBinding(config,local,mock());
  assert.equal(b.owner,owner.id);
  assert(!JSON.stringify(b).includes(config.SUPABASE_SECRET_KEY));
  assert.equal(new URL(b.url).search,'?token=test');
});
test('여러 계정, 미확인 계정, 공개 저장소, 원본 불일치 시 중단한다',async()=>{
  for(const args of [{users:[]},{users:[owner,owner]},{users:[{...owner,is_anonymous:true}]},
    {users:[{...owner,email_confirmed_at:null}]},{isPublic:true},{wrong:true}]){
    await assert.rejects(createBinding(config,local,mock(args)));
  }
});
