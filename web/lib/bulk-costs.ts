/**
 * 판매비용·원가 붙여넣기 일괄 입력.
 *
 * 엑셀에서 복사한 줄(칸 사이는 탭): 옵션ID, 수수료율(%), 개당 물류비, 개당 포장비, 개당 원가.
 * 빈칸은 "바꾸지 않음"이다. 그 날짜에 이미 적용 중인 값을 그대로 이어 쓴다.
 * 같은 줄을 다시 붙여도 (옵션, 적용 시작일)로 덮어쓰므로 중복이 생기지 않는다.
 *
 * 이 파일은 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

export type BulkStatus = "found" | "unknown" | "invalid";
export type BulkRow = {
  line: number;
  vendorItemId: string;
  feePct: number | null;
  logisticsWon: number | null;
  packingWon: number | null;
  unitCost: number | null;
  status: BulkStatus;
  problem: string | null;
};

export const BULK_STATUS_NAMES: Record<BulkStatus, string> = { found: "찾음", unknown: "모르는 옵션", invalid: "값 오류" };
export const BULK_COLUMNS = ["옵션ID", "수수료율(%)", "개당 물류비", "개당 포장비", "개당 원가"] as const;
export const ALL_PERIODS = "2000-01-01";
const MAX_ROWS = 500;

type Rule = {
  vendor_item_id: string; effective_from: string; fee_pct: number | null; logistics_won: number | null;
  packing_won: number; vat_excluded: boolean; memo?: string | null;
};

function cleanWon(cell: string): number | null | undefined {
  const text = cell.replace(/[,\s원₩]/g, "");
  if (!text) return null;
  if (!/^\d+(\.0+)?$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : undefined;
}

function cleanPct(cell: string): number | null | undefined {
  const text = cell.replace(/[\s%]/g, "");
  if (!text) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || Number(text) > 100) return undefined;
  return Number(text);
}

export function parseBulkCosts(text: string, knownOptions: Iterable<string>) {
  const known = new Set(knownOptions);
  const rows: BulkRow[] = [];
  const seen = new Set<string>();
  let skippedHeader = false;
  let tooMany = false;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    const cells = line.split("\t").map((c) => c.trim().replace(/^"(.*)"$/, "$1").trim());
    const id = cells[0] ?? "";
    // 맨 위 제목 줄(예: 옵션ID, 수수료율…)은 건너뛴다.
    if (!rows.length && !skippedHeader && !/\d/.test(id)) { skippedHeader = true; continue; }
    if (rows.length >= MAX_ROWS) { tooMany = true; break; }
    const fee = cleanPct(cells[1] ?? "");
    const logistics = cleanWon(cells[2] ?? "");
    const packing = cleanWon(cells[3] ?? "");
    const unit = cleanWon(cells[4] ?? "");
    const row: BulkRow = {
      line: index + 1, vendorItemId: id,
      feePct: fee ?? null, logisticsWon: logistics ?? null, packingWon: packing ?? null, unitCost: unit ?? null,
      status: "found", problem: null,
    };
    const problems: string[] = [];
    if (!/^\d{1,30}$/.test(id)) problems.push("옵션 ID는 숫자만 넣어 주세요");
    if (fee === undefined) problems.push("수수료율은 0~100 숫자(예: 10.8)");
    if (logistics === undefined) problems.push("물류비는 원 단위 숫자");
    if (packing === undefined) problems.push("포장비는 원 단위 숫자");
    if (unit === undefined) problems.push("원가는 원 단위 숫자");
    if (cells.length > 5 && cells.slice(5).some(Boolean)) problems.push("칸이 5개보다 많아요");
    if (!problems.length && fee === null && logistics === null && packing === null && unit === null) problems.push("넣을 값이 없어요");
    if (!problems.length && seen.has(id)) problems.push("위 줄과 같은 옵션이에요");
    if (problems.length) {
      row.status = "invalid";
      row.problem = problems.join(", ");
    } else if (!known.has(id)) {
      row.status = "unknown";
      row.problem = "최근 판매·재고 연결에 없는 옵션이에요";
    }
    if (row.status !== "invalid") seen.add(id);
    rows.push(row);
  }
  return { rows, skippedHeader, tooMany };
}

/** 그날 적용 중인 규칙(적용 시작일이 그날 이전인 것 중 가장 늦은 것). */
function ruleInEffect(rules: Rule[], id: string, day: string) {
  return rules.filter((r) => r.vendor_item_id === id && String(r.effective_from).slice(0, 10) <= day)
    .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0] ?? null;
}

/**
 * 붙여넣은 한 줄을 저장할 판매비용 규칙으로 바꾼다. 수수료율·물류비·포장비가 모두 빈칸이면 null(규칙은 건드리지 않음).
 * 빈칸은 그 날짜에 적용 중인 값을 이어 쓴다. vatExcluded 는 물류비를 새로 넣은 줄에만 적용한다.
 */
export function bulkRule(row: BulkRow, rules: Rule[], from: string, vatExcluded: boolean, memo = "붙여넣기 일괄 입력"): Rule | null {
  if (row.status !== "found") return null;
  if (row.feePct === null && row.logisticsWon === null && row.packingWon === null) return null;
  const current = ruleInEffect(rules, row.vendorItemId, from);
  const newLogistics = row.logisticsWon !== null;
  return {
    vendor_item_id: row.vendorItemId,
    effective_from: from,
    fee_pct: row.feePct ?? (current?.fee_pct == null ? null : Number(current.fee_pct)),
    logistics_won: row.logisticsWon ?? (current?.logistics_won == null ? null : Number(current.logistics_won)),
    packing_won: row.packingWon ?? Number(current?.packing_won ?? 0),
    vat_excluded: newLogistics ? vatExcluded : current?.vat_excluded ?? vatExcluded,
    memo: current && String(current.effective_from).slice(0, 10) === from ? current.memo ?? memo : memo,
  };
}
