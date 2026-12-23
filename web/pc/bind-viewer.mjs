import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { prepare } from './prepare-online.mjs';

// The only credential sent to Workers is a read capability for one file, scoped to the confirmed owner.
export async function createBinding(config, expectedData, fetcher = fetch) {
  const base=config.SUPABASE_URL.replace(/(\/rest\/v1)?\/?$/,'');
  if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(base))throw Error('project');
  const key=config.SUPABASE_SECRET_KEY;
  const headers={apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json'};
  const api=async(path,options={})=>{
    const r=await fetcher(base+path,{redirect:'error',headers,signal:AbortSignal.timeout(15000),...options});
    if(!r.ok)throw Error('connection');
    return r.json();
  };
  const {users}=await api('/auth/v1/admin/users?page=1&per_page=2');
  if(users?.length!==1 || !users[0].email_confirmed_at || users[0].is_anonymous || !/^[a-f0-9-]{36}$/i.test(users[0].id))throw Error('owner');
  const bucket=await api('/storage/v1/bucket/pc-ledger-private');
  if(bucket.public!==false || bucket.id!=='pc-ledger-private')throw Error('bucket');
  const object='/object/sign/pc-ledger-private/snapshots/ledger-2026.json';
  const result=await api('/storage/v1'+object,{method:'POST',body:JSON.stringify({expiresIn:31536000})});
  const relative=result.signedURL;
  if(!relative?.startsWith(object+'?token='))throw Error('path');
  const url=base+'/storage/v1'+relative;
  const res=await fetcher(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(!res.ok)throw Error('read');
  const remote=await res.json();
  if(remote.version!==1 || JSON.stringify(remote.data)!==JSON.stringify(expectedData.data) ||
    JSON.stringify(remote.confirmations)!==JSON.stringify(expectedData.confirmations))throw Error('mismatch');
  return {owner:users[0].id,url};
}

if(process.argv[1]?.endsWith('bind-viewer.mjs')) {
  try {
    const dir=process.env.LOCALAPPDATA;
    const config=parseEnv(readFileSync(join(dir,'CoupangLedger','.env'),'utf8'));
    const binding=await createBinding(config,prepare(join(dir,'CoupangLedgerPC')));
    if(process.argv.includes('--apply')){
      const host=new URL(config.LEDGER_WEB_URL);
      if(host.protocol!=='https:' || !/^coupang-ledger\.[a-z0-9-]+\.workers\.dev$/.test(host.hostname)) throw Error('host');
      const cli='./node_modules/wrangler/bin/wrangler.js';
      const inspect=spawnSync(process.execPath,[cli,'deployments','list','--name','coupang-ledger','--json'],{encoding:'utf8'});
      if(inspect.status!==0 || !JSON.parse(inspect.stdout).length)throw Error('deployment');
      const set=spawnSync(process.execPath,[cli,'secret','put','PC_LEDGER_VIEWER','--name','coupang-ledger'],{
        input:JSON.stringify(binding),encoding:'utf8',timeout:60000});
      if(set.status!==0)throw Error('bind');
    }
    console.log(process.argv.includes('--apply')?'전용 조회 권한 연결 완료':'비공개 읽기·원본 일치 확인 완료');
  }catch(e){
    console.error('연결 중단', ['project','owner','bucket','path','read','mismatch','host','deployment','bind','connection'].includes(e.message)?e.message:'설정 또는 연결 오류');
    process.exitCode=1;
  }
}
