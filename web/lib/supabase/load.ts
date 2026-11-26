import { redirect } from "next/navigation";
import { buildSnapshot, monthsBack, type RawLedger } from "@/lib/ledger-core";
import type { Snapshot } from "@/lib/data";
import { createClient } from "./server";

type Client = Awaited<ReturnType<typeof createClient>>;

function todayKst(): string {
  return new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** Supabase는 한 번에 1000줄까지 돌려주므로 끝까지 나눠 받는다. */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(`Supabase 읽기 실패: ${JSON.stringify(error)}`);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

export async function loadSnapshotFromSupabase(): Promise<Snapshot> {
  const supabase: Client = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const today = todayKst();
  const months = monthsBack(today);
  const start = `${months[months.length - 1]}-01`;
  const startTs = `${start}T00:00:00+09:00`;

  const [orders, claims, sales, payouts, costs, expenses, runs, state] = await Promise.all([
    fetchAll((a, b) =>
      supabase.from("orders").select("order_id,vendor_item_id,ordered_at,quantity,order_amount").gte("ordered_at", startTs).range(a, b),
    ),
    fetchAll((a, b) =>
      supabase.from("claims").select("receipt_id,order_id,vendor_item_id,claim_status,quantity").gte("created_at", startTs).range(a, b),
    ),
    fetchAll((a, b) =>
      supabase.from("sales").select("vendor_item_id,product_name,recognition_date,quantity,settlement_amount").gte("recognition_date", start).range(a, b),
    ),
    fetchAll((a, b) =>
      supabase.from("payouts").select("settlement_date,status,recognition_from,recognition_to,final_amount").gte("settlement_date", start).range(a, b),
    ),
    fetchAll((a, b) => supabase.from("product_costs").select("vendor_item_id,unit_cost,effective_from").range(a, b)),
    fetchAll((a, b) => supabase.from("expenses").select("expense_date,amount").gte("expense_date", start).range(a, b)),
    supabase.from("sync_runs").select("started_at,finished_at,status,mode,error").order("started_at", { ascending: false }).limit(30),
    supabase.from("app_state").select("key,value"),
  ]);

  const stateMap = new Map((state.data ?? []).map((r) => [r.key as string, r.value as string]));
  const raw = { orders, claims, sales, payouts, product_costs: costs, expenses, sync_runs: runs.data ?? [] } as RawLedger;
  const mode = (stateMap.get("mode") as "mock" | "live" | undefined) ?? (raw.sync_runs[0]?.mode as "mock" | "live") ?? "mock";
  return buildSnapshot(raw, { today, mode, keyExpiresOn: stateMap.get("key_expires_on") || null }) as Snapshot;
}
