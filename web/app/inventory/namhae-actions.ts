"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/app/actions";
import { movePath, RULE_LOCATIONS } from "@/lib/namhae-stock";
import { LOCATION_NAMES, type Location } from "@/lib/stock";
import { signedInClient } from "@/lib/supabase/server";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isLocation = (value: string): value is Location => Object.hasOwn(LOCATION_NAMES, value);
/** 여러 단계(예: 주문 완료 → 중국 창고 → 운송 중)를 한 번에 옮길 때 단계마다 다른 저장 요청 번호. 다시 눌러도 두 번 옮기지 않는다. */
const hopId = (base: string, hop: number) => `${base.slice(0, 34)}${hop.toString(16).padStart(2, "0")}`;

/** '남해운송 상태로 옮기기 제안' 하나를 옮긴다(사용자가 누를 때만). 기존 재고 이동(stock_move)을 단계마다 부른다. */
export async function applyNamhaeMove(_prev: FormState, form: FormData): Promise<FormState> {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const base = text("request_id");
  const lot = text("lot");
  const from = text("from");
  const to = text("to");
  const qty = Number(text("quantity"));
  if (!UUID.test(base) || !UUID.test(lot) || !isLocation(from) || !isLocation(to) || !Number.isSafeInteger(qty) || qty <= 0) {
    return { ok: false, message: "옮길 재고를 확인해 주세요." };
  }
  const path = movePath(from, to);
  if (!path.length) return { ok: false, message: "이 위치로는 옮길 수 없어요." };
  const memo = `남해운송 상태: ${text("status")}`.slice(0, 200);
  const db = await signedInClient();
  for (const [index, [hopFrom, hopTo]] of path.entries()) {
    const { error } = await db.rpc("stock_move", {
      p_id: hopId(base, index), p_lot: lot, p_kind: "transfer", p_from: hopFrom, p_to: hopTo, p_qty: qty, p_memo: memo,
    });
    if (error) {
      revalidatePath("/", "layout");
      const done = index ? ` (${LOCATION_NAMES[hopFrom]}까지는 옮겼어요)` : "";
      return { ok: false, message: (error.code === "P0001" ? error.message : "옮기지 못했어요. 다시 눌러 주세요.") + done };
    }
  }
  revalidatePath("/", "layout");
  return { ok: true, message: `${LOCATION_NAMES[from]} → ${LOCATION_NAMES[to]}, ${qty}개를 옮겼어요.` };
}

/** 남해운송 상태 → 재고 위치 규칙 저장(사용자가 고치면 '추정' 표시가 사라진다). 위치를 비우면 옮기기 제안을 하지 않는다. */
export async function saveNamhaeRule(_prev: FormState, form: FormData): Promise<FormState> {
  const status = String(form.get("status_text") ?? "").replace(/\s+/g, " ").trim();
  const location = String(form.get("location") ?? "");
  if (!status || status.length > 50) return { ok: false, message: "남해운송 상태 글자를 50자 안으로 넣어 주세요." };
  if (location && !(RULE_LOCATIONS as readonly string[]).includes(location)) return { ok: false, message: "재고 위치를 골라 주세요." };
  const db = await signedInClient();
  const { error } = await db.from("namhae_status_rules").upsert({
    status_text: status, location: location || null, kind: "transfer", guessed: false, memo: null, updated_at: new Date().toISOString(),
  }, { onConflict: "status_text" });
  if (error) return { ok: false, message: error.code === "PGRST205" ? "Supabase SQL Editor에서 namhae_stock.sql을 먼저 실행해 주세요." : "저장하지 못했어요." };
  revalidatePath("/", "layout");
  return { ok: true, message: "저장했어요." };
}

export async function deleteNamhaeRule(form: FormData): Promise<void> {
  const status = String(form.get("status_text") ?? "").trim();
  if (!status) return;
  const db = await signedInClient();
  await db.from("namhae_status_rules").delete().eq("status_text", status);
  revalidatePath("/", "layout");
}
