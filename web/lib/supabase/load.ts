import { cache } from "react";
import { redirect } from "next/navigation";
import { buildSnapshot, monthsBack, type RawLedger, type RawSaleCost } from "@/lib/ledger-core";
import type { Snapshot } from "@/lib/data";
import { createClient } from "./server";
import { fetchAll, missingRelation, todayKst } from "./read";

type Client = Awaited<ReturnType<typeof createClient>>;

export const loadLedger = cache(async () => {
  const supabase: Client = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const today = todayKst();
  const months = monthsBack(today);
  const start = `${months[months.length - 1]}-01`;
  const startTs = `${start}T00:00:00+09:00`;

  const [orders, claims, sales, payouts, costs, expenses, runs, state, saleCosts] = await Promise.all([
    fetchAll((a, b) =>
      supabase.from("orders").select("shipment_box_id,order_id,vendor_item_id,product_name,source,ordered_at,quantity,order_amount")
        .gte("ordered_at", startTs).order("order_item_key").range(a, b),
    ),
    fetchAll((a, b) =>
      supabase.from("claims").select("*").gte("created_at", startTs).order("claim_key").range(a, b),
    ),
    fetchAll((a, b) =>
      supabase.from("sales").select("sale_key,order_id,source,sale_type,sale_date,sale_amount,service_fee,vendor_item_id,product_name,recognition_date,quantity,settlement_amount")
        .gte("recognition_date", start).order("sale_key").range(a, b),
    ),
    fetchAll((a, b) =>
      supabase.from("payouts").select("settlement_date,status,recognition_from,recognition_to,final_amount").gte("settlement_date", start).order("payout_key").range(a, b),
    ),
    fetchAll((a, b) => supabase.from("product_costs").select("vendor_item_id,unit_cost,effective_from").order("vendor_item_id").order("effective_from").range(a, b)),
    fetchAll((a, b) => supabase.from("expenses").select("expense_date,amount,category").gte("expense_date", start).order("id").range(a, b)),
    supabase.from("sync_runs").select("started_at,finished_at,status,mode,error,counts_json").order("started_at", { ascending: false }).limit(30),
    supabase.from("app_state").select("key,value"),
    fetchAll<RawSaleCost>((a, b) =>
      supabase.from("inventory_sale_costs").select("sale_key,quantity,cost_amount").gte("recognition_date", start).order("sale_key").range(a, b),
    ).catch((error: unknown) => {
      if (missingRelation(error)) return [];
      throw error;
    }),
  ]);

  const stateMap = new Map((state.data ?? []).map((r) => [r.key as string, r.value as string]));
  const raw = { orders, claims, sales, payouts, product_costs: costs, inventory_sale_costs: saleCosts,
    expenses, sync_runs: runs.data ?? [] } as RawLedger;
  const mode = (stateMap.get("mode") as "mock" | "live" | undefined) ?? (raw.sync_runs[0]?.mode as "mock" | "live") ?? "mock";
  if (runs.error || state.error) throw runs.error ?? state.error;
  // 4개월 화면 경계 이전에 인식된 원판매와 선행 환불을 함께 가져온다.
  const ids = [...new Set(raw.sales.filter(s=>s.quantity<0 && s.order_id).map(s=>s.order_id!))];
  for (let i=0;i<ids.length;i+=50) {
    const earlier = await fetchAll<RawLedger["sales"][number]>((a,b)=>supabase.from("sales")
      .select("sale_key,order_id,source,sale_type,sale_date,sale_amount,service_fee,vendor_item_id,product_name,recognition_date,quantity,settlement_amount")
      .in("order_id",ids.slice(i,i+50)).lt("recognition_date",start).order("sale_key").range(a,b));
    raw.sales.push(...earlier);
    const keys = earlier.map(s=>s.sale_key!);
    for (let j=0;j<keys.length;j+=40) {
      const links = await supabase.from("inventory_sale_costs").select("sale_key,quantity,cost_amount").in("sale_key",keys.slice(j,j+40));
      if (links.error && !missingRelation(links.error)) throw links.error;
      raw.inventory_sale_costs!.push(...(links.data ?? []));
    }
  }
  return {raw,meta:{ today, mode, keyExpiresOn:stateMap.get("key_expires_on") || null }};
});

export async function loadSnapshotFromSupabase(): Promise<Snapshot> {
  const {raw,meta} = await loadLedger();
  return buildSnapshot(raw, meta) as Snapshot;
}
