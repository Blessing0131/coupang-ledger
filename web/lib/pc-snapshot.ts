import { createClient, supabaseEnabled } from "@/lib/supabase/server";
import { supabaseEnv } from "@/lib/supabase/env";
import { readSignedLedger } from "@/lib/pc-viewer";
import { demoMode } from "@/lib/demo";


const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const unavailable = (status: number) => Response.json({error:"저장된 장부를 열 수 없습니다."},{status,headers});

// Optional single-object server binding, otherwise use the owner's Storage RLS.
// Never accept an object path or service-role key from the browser.
export async function pcSnapshotResponse() {
  if (demoMode()) {
    return Response.json({version:1, updatedAt:"2026-12-01T00:00:00.000Z",confirmations:[],
      data:{rows:[{date:"2026-12-01",quantity:1,amount:20000,ad:1000,adSource:"center",
        margin:5000,source:"연습용 가짜 데이터",items:[{name:"연습 상품",channel:"seller",id:"123",
        amount:20000,quantity:1,unitMargin:5000,margin:5000}]}],rates:[],expenses:[]},demo:true},{headers});
  }
  if (!supabaseEnabled()) return unavailable(503);
  try {
    const client=await createClient();
    const {data:{user},error}=await client.auth.getUser();
    if (error || !user) return unavailable(401);
    const secret=process.env.PC_LEDGER_VIEWER;
    if(secret){
      const {owner,url}=JSON.parse(secret);
      if(user.id!==owner || typeof url!=="string") return unavailable(403);
      const source=new URL(url);
      if(source.origin!==supabaseEnv().url || source.protocol!=="https:" ||
        source.pathname!=="/storage/v1/object/sign/pc-ledger-private/snapshots/ledger-2026.json" ||
        !source.searchParams.has("token")) return unavailable(403);
      const body=await readSignedLedger(source);
      if(body===null) return unavailable(503);
      if(body.length>3*1024*1024) return unavailable(502);
      const parsed=JSON.parse(body);
      if(parsed?.version!==1 || !Array.isArray(parsed.data?.rows) || !Array.isArray(parsed.confirmations)) return unavailable(502);
      return Response.json(parsed,{headers});
    }
    const result=await client.storage.from("pc-ledger-private").download("snapshots/ledger-2026.json");
    if (result.error || !result.data || result.data.size>3*1024*1024) return unavailable(403);
    const snapshot=JSON.parse(await result.data.text());
    if(snapshot?.version!==1 || !Array.isArray(snapshot.data?.rows) ||
       !Array.isArray(snapshot.confirmations)) return unavailable(502);
    return Response.json(snapshot,{headers});
  } catch {
    return unavailable(503);
  }
}
