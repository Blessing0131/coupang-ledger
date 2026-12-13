"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { demoMode, demoRuntime } from "@/lib/demo";

/** 개발자 검토 모드: 가짜 장부를 처음 상태로 되돌린다. */
export async function resetDemoData(): Promise<void> {
  if (!demoMode()) return;
  await (await demoRuntime()).resetDemo();
  revalidatePath("/", "layout");
  redirect("/lab/dev?reset=1");
}
