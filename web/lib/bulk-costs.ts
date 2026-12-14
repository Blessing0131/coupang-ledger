/**
 * 판매비용·원가 붙여넣기 일괄 입력.
 *
 * 엑셀에서 복사한 줄(칸 사이는 탭): 옵션ID, 수수료율(%), 개당 배송·물류비, 개당 포장비, 개당 원가.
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
export const BULK_COLUMNS = ["옵션ID", "수수료율(%)", "개당 배송·물류비", "개당 포장비", "개당 원가"] as const;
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

function cleanPct(cell: string): number | null | undefined | "fraction" {
  const text = cell.replace(/[\s%]/g, "");
  if (!text) return null;
  if (/^0?\.\d+$/.test(text) && Number(text) > 0) return "fraction";   // 0.11 처럼 비율로 적은 값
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
      feePct: typeof fee === "number" ? fee : null, logisticsWon: logistics ?? null, packingWon: packing ?? null, unitCost: unit ?? null,
      status: "found", problem: null,
    };
    const problems: string[] = [];
    if (!/^\d{1,30}$/.test(id)) problems.push("옵션 ID는 숫자만 넣어 주세요");
    if (fee === "fraction") problems.push("수수료율은 % 숫자로 적어요 (예: 10.8)");
    if (fee === undefined) problems.push("수수료율은 0~100 숫자(예: 10.8)");
    if (logistics === undefined) problems.push("개당 배송·물류비는 원 단위 숫자");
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

const dayOf = (value: string) => String(value).slice(0, 10);
const numOrNull = (value: number | null | undefined) => value == null ? null : Number(value);

export type UnitCostRow = { vendor_item_id: string; unit_cost: number; effective_from: string };

/** 붙여 넣은(빈칸이 아닌) 칸을 기존 규칙 위에 얹는다. 나머지 칸은 그대로. */
function applyPasted(rule: Rule, row: BulkRow, vatExcluded: boolean): Rule {
  return {
    ...rule,
    fee_pct: row.feePct ?? numOrNull(rule.fee_pct),
    logistics_won: row.logisticsWon ?? numOrNull(rule.logistics_won),
    packing_won: row.packingWon ?? Number(rule.packing_won ?? 0),
    vat_excluded: row.logisticsWon !== null ? vatExcluded : rule.vat_excluded,
  };
}

function sameRule(a: Rule, b: Rule) {
  return numOrNull(a.fee_pct) === numOrNull(b.fee_pct) && numOrNull(a.logistics_won) === numOrNull(b.logistics_won)
    && Number(a.packing_won ?? 0) === Number(b.packing_won ?? 0) && a.vat_excluded === b.vat_excluded;
}

/**
 * 붙여넣은 한 줄로 저장할 판매비용 규칙들. 수수료율·물류비·포장비가 모두 빈칸이면 [] (규칙은 건드리지 않음).
 * - 날짜를 고르면: 그 날짜 줄 하나. 빈칸은 그 날짜에 적용 중인 값을 이어 쓴다.
 * - '모든 기간'(ALL_PERIODS): 2000-01-01 줄 + 그 옵션의 이후 모든 줄에 붙여 넣은 칸을 똑같이 넣는다(다른 칸은 그대로).
 *   2000-01-01 줄이 없으면 빈칸은 오늘(today) 적용 중인 값을 쓴다.
 * vatExcluded 는 물류비를 붙여 넣은 줄에만 적용한다. 이후 줄은 실제로 바뀌는 것만 돌려준다.
 */
export function bulkRuleRows(row: BulkRow, rules: Rule[], from: string, vatExcluded: boolean,
  today: string, memo = "붙여넣기 일괄 입력"): Rule[] {
  if (row.status !== "found") return [];
  if (row.feePct === null && row.logisticsWon === null && row.packingWon === null) return [];
  const own = rules.filter((r) => r.vendor_item_id === row.vendorItemId);
  const existing = own.find((r) => dayOf(r.effective_from) === from);
  const base: Rule = existing
    ? { ...existing, effective_from: from }
    : (() => {
      const current = ruleInEffect(own, row.vendorItemId, from === ALL_PERIODS ? today : from);
      return {
        vendor_item_id: row.vendorItemId, effective_from: from,
        fee_pct: numOrNull(current?.fee_pct), logistics_won: numOrNull(current?.logistics_won),
        packing_won: Number(current?.packing_won ?? 0), vat_excluded: current?.vat_excluded ?? vatExcluded, memo,
      };
    })();
  const result: Rule[] = [{ ...applyPasted(base, row, vatExcluded), memo: base.memo ?? memo }];
  if (from === ALL_PERIODS) {
    for (const later of own.filter((r) => dayOf(r.effective_from) > ALL_PERIODS)) {
      const next = applyPasted({ ...later, effective_from: dayOf(later.effective_from) }, row, vatExcluded);
      if (!sameRule(next, later)) result.push(next);
    }
  }
  return result;
}

/** 붙여넣은 원가로 저장할 원가 이력들. '모든 기간'이면 이후에 넣어 둔 원가도 모두 같은 값으로 바꾼다. */
export function bulkCostRows(row: BulkRow, costs: UnitCostRow[], from: string): UnitCostRow[] {
  if (row.status !== "found" || row.unitCost === null) return [];
  const result = [{ vendor_item_id: row.vendorItemId, unit_cost: row.unitCost, effective_from: from }];
  if (from === ALL_PERIODS) {
    for (const later of costs) {
      if (later.vendor_item_id !== row.vendorItemId || dayOf(later.effective_from) <= ALL_PERIODS) continue;
      if (Number(later.unit_cost) !== row.unitCost) {
        result.push({ vendor_item_id: row.vendorItemId, unit_cost: row.unitCost, effective_from: dayOf(later.effective_from) });
      }
    }
  }
  return result;
}

/** '모든 기간'으로 저장할 때 함께 바뀌는 이후 기록 수(화면 확인표의 "이후 기록 N개도 함께 바뀌어요"). */
export function laterRecordCount(row: BulkRow, rules: Rule[], costs: UnitCostRow[], from: string, today: string,
  vatExcluded = true) {
  if (from !== ALL_PERIODS) return 0;
  return Math.max(0, bulkRuleRows(row, rules, from, vatExcluded, today).length - 1)
    + Math.max(0, bulkCostRows(row, costs, from).length - 1);
}

/** 예전 이름(한 줄만). 날짜를 고른 저장에서는 bulkRuleRows 의 첫 줄과 같다. */
export function bulkRule(row: BulkRow, rules: Rule[], from: string, vatExcluded: boolean,
  memo = "붙여넣기 일괄 입력", today = "9999-12-31"): Rule | null {
  return bulkRuleRows(row, rules, from, vatExcluded, today, memo)[0] ?? null;
}
