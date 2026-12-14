/**
 * 상품별 광고비 나누기(ROADMAP 단계 5, D3).
 *
 * - 그날 광고비 합계는 dailySales(daily-sales.ts)의 advertising 을 그대로 받는다
 *   (상세 보고서 ads_pa + ads_nca, 없으면 예전 화면 CSV ads_growth). 이 파일은 합계를 새로 만들지 않는다.
 * - 상품별 광고비는 광고센터 상세 보고서가 함께 저장한 ads_products_pa · ads_products_nca 줄(광고집행 옵션ID별)이다.
 *   광고비는 광고를 집행한 옵션에 붙인다(전환이 난 옵션이 아님, 저장된 그대로). 같은 날 같은 옵션의 PA·NCA는 더한다.
 * - 상품 미배분 광고비 = 그날 광고비 합계 − 상품별 광고비 합. 간단 CSV만 있는 날은 그날 합계 전부가 미배분이다.
 *   상품별 합이 그날 합계보다 크면 음수로 두지 않고 'over'로 표시한다(그날 미배분은 0, 넘친 금액은 excess).
 *   단 옵션 수의 절반(올림) 원 이하로 넘치는 것은 옵션마다 반올림한 차이로 보고 'split'(미배분 0, rounding 에 차이)로 둔다
 *   (예전 업로드. 지금 파서는 roundParts 로 합을 맞춘다).
 * - 14일 전환매출은 광고한 날부터 14일이 지나기 전에 올린 보고서면 아직 쌓이는 중이다(open14d, 화면 '집계 중').
 *   올린 시각(saved_at)을 모르면 판단하지 않는다.
 * - 광고 전환매출은 1일·14일을 따로 둔다. 전환매출 칸이 없는 보고서(신규 구매 고객 확보 NCA)의 광고비는
 *   광고 수익률 계산에서 빼고(0원 매출로 치지 않음) conversionPartial 로 알린다.
 * - 부가세 제외 보기(vat = "ex"): 광고비·전환매출을 하루·옵션마다 ÷1.1 후 원 단위 반올림(margin.ts 와 같은 어림값).
 *   미배분은 (그날 합계 ÷1.1) − (옵션별 ÷1.1 합)이라, 부가세 포함 보기에서는 상품별 + 미배분 = 그날 광고비가 원 단위까지 맞는다.
 * - 이 파일의 금액은 화면에 보여 주기만 한다. 순수익·광고비 뺀 마진은 그날 합계로만 빼므로 상품별 광고비를 또 빼면 안 된다.
 *
 * 타입 말고는 margin.ts 만 가져온다(테스트에서 Node로 바로 실행).
 */
import type { AdProductItem } from "./daily-reports";
import { vatAmount, type VatView } from "./margin.ts";

export type AdWindow = "14d" | "1d";
export const AD_WINDOW_NAMES: Record<AdWindow, string> = { "14d": "14일 이내 구매", "1d": "당일 구매" };

/** 옵션 하나의 광고 자료(하루 또는 기간 합). 금액은 보기 기준(부가세 포함 또는 ÷1.1). */
export type AdOption = {
  vendorItemId: string;
  /** 광고 보고서의 광고집행 상품명 */
  name: string;
  /** 광고비 */
  amount: number;
  /** 광고 전환매출(1일·14일). 전환매출 자료가 하나도 없으면 null */
  revenue1d: number | null;
  revenue14d: number | null;
  /** 전환매출 자료가 있는 줄의 광고비(광고 수익률의 분모) */
  spend1d: number;
  spend14d: number;
  clicks: number | null;
  impressions: number | null;
  /** 14일 전환매출이 아직 쌓이는 중인 날의 광고가 섞였는지(보고서를 광고한 날 + 14일 전에 올림) */
  open14d: boolean;
};

export type DayAdStatus =
  /** 광고비 자료 없음 */
  | "none"
  /** 그날 합계만 있고 상품별 자료가 없음(간단 CSV 등): 합계 전부 미배분 */
  | "total_only"
  /** 상품별 합 ≤ 그날 합계 */
  | "split"
  /** 상품별 합 > 그날 합계: 확인 필요 */
  | "over"
  /** 상품별 자료는 있는데 그날 합계가 없음: 확인 필요 */
  | "no_total";

export type DayAds = {
  date: string;
  /** 그날 광고비 합계(dailySales 의 advertising, 보기 기준). 없으면 null */
  total: number | null;
  options: AdOption[];
  /** 상품별 광고비 합 */
  allocated: number;
  /** 상품 미배분 광고비. 그날 합계가 없거나 상품별 합이 넘치면 null */
  unallocated: number | null;
  /** 상품별 합이 그날 합계보다 많은 금액(over 일 때만 0보다 큼) */
  excess: number;
  /** 반올림 차이로 상품별 합이 그날 합계보다 조금 많은 금액(split 으로 봄) */
  rounding: number;
  status: DayAdStatus;
};

const addDays = (day: string, delta: number) => new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);

/** 광고한 날 date 의 14일 전환매출이 savedAt(보고서를 올린 시각)에 아직 쌓이는 중이었는지. savedAt 을 모르면 false */
export function conversionWindowOpen(date: string, savedAt: string | null | undefined, days = 14) {
  const saved = Date.parse(savedAt ?? "");
  if (Number.isNaN(saved)) return false;
  return saved < Date.parse(`${addDays(date, days)}T00:00:00+09:00`);
}

const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

function toOption(item: AdProductItem, vat: VatView, open14d: boolean): AdOption {
  const amount = vatAmount(Number(item.amount), vat);
  const r1 = item.conversionRevenue1d === null ? null : vatAmount(Number(item.conversionRevenue1d), vat);
  const r14 = item.conversionRevenue14d === null ? null : vatAmount(Number(item.conversionRevenue14d), vat);
  return {
    vendorItemId: item.vendorItemId, name: String(item.name ?? "").trim(), amount,
    revenue1d: r1, revenue14d: r14, spend1d: r1 === null ? 0 : amount, spend14d: r14 === null ? 0 : amount,
    clicks: item.clicks === null ? null : Number(item.clicks), impressions: item.impressions === null ? null : Number(item.impressions),
    open14d: open14d && r14 !== null,
  };
}

function merge(a: AdOption, b: AdOption): AdOption {
  return {
    vendorItemId: a.vendorItemId, name: a.name || b.name, amount: a.amount + b.amount,
    revenue1d: add(a.revenue1d, b.revenue1d), revenue14d: add(a.revenue14d, b.revenue14d),
    spend1d: a.spend1d + b.spend1d, spend14d: a.spend14d + b.spend14d,
    clicks: add(a.clicks, b.clicks), impressions: add(a.impressions, b.impressions),
    open14d: a.open14d || b.open14d,
  };
}

/** 같은 옵션끼리 더한다(같은 날 PA·NCA, 또는 여러 날). 광고비 큰 순. */
export function mergeAdOptions(list: AdOption[]): AdOption[] {
  const byId = new Map<string, AdOption>();
  for (const o of list) {
    const before = byId.get(o.vendorItemId);
    byId.set(o.vendorItemId, before ? merge(before, o) : { ...o });
  }
  return [...byId.values()].sort((a, b) => b.amount - a.amount || a.vendorItemId.localeCompare(b.vendorItemId));
}

/**
 * 하루 광고비를 상품별·미배분으로 나눈다.
 * total: 그날 광고비 합계(dailySales 결과의 advertising, 부가세 포함 원래 금액). items: 그날 ads_products_pa·ads_products_nca 의 줄.
 * savedAt: 그날 상세 보고서를 올린 시각(14일 전환매출 집계 중인지 보는 데 씀).
 */
export function dayAds(date: string, total: number | null, items: AdProductItem[], vat: VatView = "in",
  options: { savedAt?: string | null } = {}): DayAds {
  const rawAllocated = items.reduce((sum, item) => sum + Number(item.amount), 0);
  const open14d = conversionWindowOpen(date, options.savedAt);
  const list = mergeAdOptions(items.map((item) => toOption(item, vat, open14d)));
  const allocated = list.reduce((sum, o) => sum + o.amount, 0);
  const shownTotal = total === null ? null : vatAmount(total, vat);
  const base = { date, options: list, allocated, excess: 0, rounding: 0 };
  if (total === null) return { ...base, total: null, unallocated: null, status: items.length ? "no_total" : "none" };
  if (!items.length) return { ...base, total: shownTotal, allocated: 0, unallocated: shownTotal, status: "total_only" };
  const over = rawAllocated - total;
  if (over > Math.ceil(items.length / 2)) {
    return { ...base, total: shownTotal, unallocated: null, excess: allocated - shownTotal!, status: "over" };
  }
  // 반올림 차이(옵션별 반올림, 부가세 제외 ÷1.1)로 생기는 몇 원 음수만 0으로 맞춘다.
  return { ...base, total: shownTotal, unallocated: Math.max(0, shownTotal! - allocated), rounding: Math.max(0, allocated - shownTotal!), status: "split" };
}

export type PeriodAds = {
  /** 그날 합계를 아는 날의 광고비 합(월 손익의 쿠팡 광고비와 같은 값). 하루도 없으면 null */
  total: number | null;
  /** 상품별 광고비 합 */
  allocated: number;
  /** 상품 미배분 광고비 합(확인 필요한 날은 빼고) */
  unallocated: number;
  /** 옵션별 기간 합 */
  options: AdOption[];
  /** 상품별 자료가 있는 날 */
  splitDays: number;
  /** 광고비는 있는데 상품별 자료가 없는 날(간단 CSV만): 그날 광고비 전부가 미배분 */
  totalOnlyDays: string[];
  /** 상품별 합이 그날 광고비보다 많은 날 */
  overDays: { date: string; excess: number }[];
  /** 상품별 자료는 있는데 그날 광고비 합계가 없는 날 */
  noTotalDays: string[];
  /** 옵션별 광고비가 기간 일부 날짜만 덮음(간단 CSV만 있는 날·합계 없는 날이 있음): 옵션 광고 값은 '일부 기간 기준' */
  partialDays: number;
  /** 상품별 광고비가 있는지(하루라도) */
  hasOptions: boolean;
};

export function periodAds(days: DayAds[]): PeriodAds {
  const known = days.filter((d) => d.total !== null);
  const withOptions = days.filter((d) => d.options.length > 0);
  return {
    total: known.length ? known.reduce((sum, d) => sum + d.total!, 0) : null,
    allocated: days.reduce((sum, d) => sum + d.allocated, 0),
    unallocated: days.reduce((sum, d) => sum + (d.unallocated ?? 0), 0),
    options: mergeAdOptions(days.flatMap((d) => d.options)),
    splitDays: withOptions.length,
    totalOnlyDays: days.filter((d) => d.status === "total_only" && (d.total ?? 0) !== 0).map((d) => d.date),
    overDays: days.filter((d) => d.status === "over").map((d) => ({ date: d.date, excess: d.excess })),
    noTotalDays: days.filter((d) => d.status === "no_total").map((d) => d.date),
    partialDays: days.filter((d) => (d.status === "total_only" && (d.total ?? 0) !== 0) || d.status === "no_total").length,
    hasOptions: withOptions.length > 0,
  };
}

/** 광고 수익률(전환매출 ÷ 광고비, 1 = 100%). 전환매출 자료가 있는 광고비가 0이면 null */
export function adReturn(o: Pick<AdOption, "revenue1d" | "revenue14d" | "spend1d" | "spend14d">, window: AdWindow = "14d") {
  const revenue = window === "1d" ? o.revenue1d : o.revenue14d;
  const spend = window === "1d" ? o.spend1d : o.spend14d;
  return revenue === null || spend <= 0 ? null : revenue / spend;
}

/** 전환매출 자료가 없는 광고비가 섞였는지(NCA 등) */
export const conversionPartial = (o: Pick<AdOption, "amount" | "spend14d">) => o.amount > 0 && o.spend14d < o.amount;

/**
 * 손익분기 광고 수익률(1 = 100%) = 1 ÷ 광고 전 마진율. 마진율을 모르거나 0 이하이면 null.
 * 광고 수익률이 이 값보다 낮으면 광고할수록 손해다(광고비 1원으로 번 매출의 마진이 1원이 안 됨).
 */
export function breakEvenAdReturn(marginRate: number | null) {
  return marginRate === null || !(marginRate > 0) ? null : 1 / marginRate;
}
