export function pcMonth(value: unknown): string {
  return typeof value === "string" && value >= "2026-01" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : "";
}

export function viewerPath(value: unknown) {
  const month = pcMonth(value);
  return "/pc-ledger/" + (month ? "?month=" + month : "");
}

export function dailyTarget(params: URLSearchParams) {
  const month = params.get("month");
  if ((month && !pcMonth(month)) || params.get("view") === "orders" || params.has("day")) return null;
  return viewerPath(month);
}

// Workers accepts manual/follow only. Check status before reading the file.
export async function readSignedLedger(source: URL) {
  const response = await fetch(source, {
    cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(12000),
  });
  if (response.status !== 200) return null;
  return response.text();
}
