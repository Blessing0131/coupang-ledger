"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/app/actions";
import { applyStock } from "@/app/stock-actions";
import { signedInClient } from "@/lib/supabase/server";

const SOURCES = new Set(["namhae", "namhae_total", "excel", "excel_total"]);
const missingTable = (error: { code?: string } | null) => Boolean(error && (error.code === "PGRST205" || error.code === "42P01"));

/**
 * '남해운송 주문으로 매입 만들기'·'남해운송 엑셀'의 저장.
 * 1) 기존 매입 등록(stock_create_purchase, 남해운송 주문번호 연결)  2) '다음에도 이 상품으로 연결'한 상품 연결
 * 3) 매입 줄마다 수량·단가가 남해운송 자료에서 왔는지 직접 넣었는지(namhae_purchase_lines).
 * 줄 칸 이름: l{번호}_use·_sku·_qty·_cny·_key·_pro·_order·_name·_link·_qty_src·_qty_orig·_cny_src·_cny_orig
 */
export async function createNamhaePurchase(_prev: FormState, form: FormData): Promise<FormState> {
  const count = Number(form.get("line_count") ?? 0);
  if (!Number.isInteger(count) || count < 1 || count > 500) return { ok: false, message: "매입할 상품이 없어요." };
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const used = Array.from({ length: count }, (_, i) => i).filter((i) => form.get(`l${i}_use`) === "on");
  if (!used.length) return { ok: false, message: "매입에 넣을 상품을 하나 이상 골라 주세요." };
  if (used.length > 60) return { ok: false, message: "매입 한 건에는 상품을 60줄까지 넣을 수 있어요. 나눠서 만들어 주세요." };
  const missingSku = used.filter((i) => !text(`l${i}_sku`));
  if (missingSku.length) return { ok: false, message: `재고 상품을 고르지 않은 줄이 있어요: ${missingSku.map((i) => text(`l${i}_name`) || `${i + 1}번`).slice(0, 3).join(", ")}` };
  const empty = used.filter((i) => !text(`l${i}_qty`) || !text(`l${i}_cny`));
  if (empty.length) {
    return { ok: false, message: `수량·위안 단가를 넣어 주세요(남해운송 자료에 없어서 직접 입력): ${empty.map((i) => text(`l${i}_name`) || `${i + 1}번`).slice(0, 3).join(", ")}` };
  }

  const stock = new FormData();
  stock.set("operation", "purchase");
  for (const name of ["request_id", "supplier", "purchase_on", "paid_on", "deposit_on", "namhae", "rate", "goods", "fee"]) {
    stock.set(name, text(name));
  }
  for (const i of used) {
    stock.append("line_sku", text(`l${i}_sku`));
    stock.append("line_qty", text(`l${i}_qty`));
    stock.append("line_cny", text(`l${i}_cny`));
  }
  const created = await applyStock(stock);
  if (!created?.ok) return created ?? { ok: false, message: "저장하지 못했어요." };

  const db = await signedInClient();
  const purchaseId = text("request_id");
  const source = (i: number, kind: "qty" | "cny") => {
    const src = text(`l${i}_${kind}_src`);
    const orig = text(`l${i}_${kind}_orig`);
    const value = text(`l${i}_${kind}`);
    const same = kind === "qty" ? Number(orig) === Number(value) : orig !== "" && Number(orig) === Number(value);
    return SOURCES.has(src) && orig !== "" && same ? src : "typed";
  };
  const notes: string[] = [];
  const links = used.filter((i) => form.get(`l${i}_link`) === "on" && text(`l${i}_key`))
    .map((i) => ({ product_code: text(`l${i}_key`).slice(0, 520), sku: text(`l${i}_sku`), memo: text(`l${i}_name`).slice(0, 200) || null,
      updated_at: new Date().toISOString() }));
  if (links.length) {
    const unique = [...new Map(links.map((l) => [l.product_code, l])).values()];
    const { error } = await db.from("namhae_product_links").upsert(unique, { onConflict: "product_code" });
    if (missingTable(error)) notes.push("상품 연결은 namhae_stock.sql 실행 뒤에 저장돼요.");
    else if (error) notes.push("상품 연결은 저장하지 못했어요.");
    else notes.push(`다음에도 쓸 상품 연결 ${unique.length}개를 저장했어요.`);
  }
  const provenance = used.map((i, index) => {
    const qty = source(i, "qty");
    const price = source(i, "cny");
    return {
      purchase_id: purchaseId, line_no: index + 1,
      order_no: text(`l${i}_order`).slice(0, 30) || null, pro_no: text(`l${i}_pro`).slice(0, 20) || null,
      product_code: text(`l${i}_key`).slice(0, 520) || null,
      quantity_from: qty === "namhae" || qty === "excel" ? qty : "typed", price_from: price,
    };
  });
  const { error } = await db.from("namhae_purchase_lines").upsert(provenance, { onConflict: "purchase_id,line_no" });
  if (error && !missingTable(error)) notes.push("수량·단가 출처 기록은 저장하지 못했어요(매입은 저장됨).");
  revalidatePath("/", "layout");
  const fromNamhae = provenance.filter((p) => p.quantity_from !== "typed" || p.price_from !== "typed").length;
  return {
    ok: true,
    message: `매입을 만들었어요(상품 ${used.length}줄, 재고 '주문 완료'에 들어감${fromNamhae ? ` · 남해운송 자료·엑셀로 채운 줄 ${fromNamhae}개` : ""}). ${notes.join(" ")}`.trim(),
  };
}

/** 남해운송 상품 하나를 재고 상품에 연결(또는 연결 풀기). */
export async function saveNamhaeLink(_prev: FormState, form: FormData): Promise<FormState> {
  const key = String(form.get("product_code") ?? "").trim().slice(0, 520);
  const sku = String(form.get("sku") ?? "").trim();
  if (!key) return { ok: false, message: "남해운송 상품을 찾을 수 없어요." };
  const db = await signedInClient();
  const { error } = sku
    ? await db.from("namhae_product_links").upsert({ product_code: key, sku, memo: String(form.get("memo") ?? "").slice(0, 200) || null,
      updated_at: new Date().toISOString() }, { onConflict: "product_code" })
    : await db.from("namhae_product_links").delete().eq("product_code", key);
  if (missingTable(error)) return { ok: false, message: "Supabase SQL Editor에서 namhae_stock.sql을 먼저 실행해 주세요." };
  if (error) return { ok: false, message: error.code === "23503" ? "재고에 등록한 상품을 골라 주세요." : "저장하지 못했어요." };
  revalidatePath("/", "layout");
  return { ok: true, message: sku ? "연결했어요." : "연결을 풀었어요." };
}

/** '이 주문은 매입으로 만들지 않기'(이미 손으로 넣은 매입 등). 다시 누르면 되돌린다. */
export async function skipNamhaeOrder(form: FormData): Promise<void> {
  const orderNo = String(form.get("order_no") ?? "").trim();
  if (!orderNo) return;
  const db = await signedInClient();
  await db.from("namhae_orders").update({ purchase_skipped: form.get("skip") === "1" }).eq("order_no", orderNo);
  revalidatePath("/", "layout");
}
