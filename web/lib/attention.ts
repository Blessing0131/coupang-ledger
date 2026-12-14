/**
 * 사용자가 직접 넣어야 하는 자료 중 빠진 것을 모은다. 일별 첫 화면 위 '입력이 필요해요' 알림에 쓴다.
 *
 * 쿠팡 API로 받을 수 없어 사람이 넣어야 하는 것:
 * - Wing 상품별 판매 파일, 광고센터 광고비 CSV (날짜별 업로드)
 * - 옵션별 판매비용(로켓그로스 물류비, 택배비, API에 없는 수수료율), 개당 원가
 * - 매입 2차 결제·운임(원가 확정), 그날 적용 환율(시장 환율 자동 수집이 멈췄을 때 직접 입력),
 *   남해운송 주간 환율(최근 60일 안에 넣은 적이 있는 사용자만, 재매입 예상 원가용)
 * - (낮은 순위) 로켓그로스 정산 리포트 엑셀: 실제 수수료·물류비 확인용
 * - (낮은 순위) 이번 달 고정지출(비용 입력·매달 나가는 돈): 하나도 없으면 월 순수익이 실제보다 크게 보인다
 * - 남해운송(namhae_stock.sql 설치 뒤만): 매입으로 만들지 않은 주문, 재고 상품과 연결 안 된 상품, 상태에 맞춰 옮길 재고
 * 그 밖에: 쿠팡 API 키 만료, 장부 서버 SQL 설치.
 *
 * 이 파일은 다른 파일을 가져오지 않는다(테스트에서 Node로 바로 실행하기 위해).
 */

export type AttentionItem = {
  key: string;
  level: "urgent" | "warn";
  title: string;
  detail: string;
  href: string;
  action: string;
};

export type AttentionInput = {
  today: string;
  /** 주문이 있었던 날짜(최근) */
  orderDays: string[];
  /** 일별 자료가 있는 (날짜, 종류). 표가 없으면 null */
  dailyReports: { report_date: string; source: string }[] | null;
  /** 최근 판매된 옵션과 이름 */
  soldOptions: { vendorItemId: string; name: string }[];
  /** 판매비용이 빠진 옵션 ID. 판매비용 표가 없으면 null */
  missingSellingCost: string[] | null;
  /** 직접 입력한 원가가 있거나 재고 상품에 연결된 옵션 ID */
  optionsWithCost: string[];
  /** 매입·재고 표가 없으면 null */
  stock: {
    unfinalizedPurchases: number; purchases: number; rateCoversToday: boolean;
    /** 재고 상품에 연결한 쿠팡 옵션 수(생략하면 0으로 봄) */
    linkedOptions?: number;
    /** 오늘이나 어제 적용 환율(직접 입력·남해운송 주간·시장 환율)이 있는지. cost_basis.sql 실행 전이면 null, 확인 안 했으면 생략 */
    appliedRateRecent?: boolean | null;
    /**
     * 최근 60일 안에 남해운송 주간 환율을 넣은 적이 있는지(그 방식을 쓰는 사용자). 아니면 주간 환율 알림을 띄우지 않는다.
     * 생략하면 false(묻지 않음).
     */
    weeklyRateUsed?: boolean;
  } | null;
  keyExpiresOn: string | null;
  /**
   * 로켓그로스 정산 리포트. growthOrders: 최근 30일 로켓그로스 주문이 있었는지,
   * recentLines: 최근 45일(매출인식일) 정산 리포트 줄이 있는지. 표가 없거나 확인하지 않았으면 null/생략(알림 안 함).
   */
  rgSettlement?: { growthOrders: boolean; recentLines: boolean } | null;
  /**
   * 이번 달 고정지출. expenses: 이번 달 비용 입력 수, recurring: 이번 달에 들어가는 매달 나가는 돈 수
   * (recurring_expenses.sql 실행 전이면 null). 비용 표가 없거나 확인하지 않았으면 null/생략(알림 안 함).
   */
  fixedCosts?: { expenses: number; recurring: number | null } | null;
  /**
   * 남해운송 주문 → 매입·재고(web/lib/namhae-stock.ts namhaeAttentionCounts). namhae_stock.sql 실행 전이거나 확인하지 않았으면 null/생략.
   * openOrders: 매입으로 만들지 않은 주문, unlinkedProducts: 재고 상품과 연결 안 된 상품, moves: 상태에 맞춰 옮길 재고(제안 수)
   */
  namhae?: { openOrders: number; unlinkedProducts: number; moves: number } | null;
};

const LOOKBACK_DAYS = 14;
/** 일별 환율 칸(매입·환율 화면). 두 환율 알림 모두 여기로 보낸다. */
const FX_HREF = "/purchases#fx-daily";
/** 판매비용 화면에서 그 옵션 카드로 바로 간다. */
const optionHref = (vendorItemId: string) => `/costs#option-${vendorItemId}`;
const WING_SOURCES = new Set(["wing_products", "wing_seller", "wing_growth", "wing_summary"]);
// 광고비 자료: 예전 화면 CSV, 엑셀 보관값, 광고센터 일별 보고서(매출성장 PA·신규 구매 고객 확보 NCA) 중 하나라도 있으면 있음.
const AD_SOURCES = new Set(["ads_growth", "ads_archive", "ads_pa", "ads_nca"]);

function addDays(day: string, delta: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
}

function dayList(days: string[]) {
  const shown = days.slice(0, 3).map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join(", ");
  return days.length > 3 ? `${shown} 외 ${days.length - 3}일` : shown;
}

function nameList(options: { name: string }[]) {
  const shown = options.slice(0, 2).map((o) => o.name).join(", ");
  return options.length > 2 ? `${shown} 외 ${options.length - 2}개` : shown;
}

export function attentionItems(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  const yesterday = addDays(input.today, -1);
  const from = addDays(input.today, -LOOKBACK_DAYS);
  // 오늘 자료는 아직 나오지 않으므로 어제까지만 본다.
  const recentDays = Array.from({ length: LOOKBACK_DAYS }, (_, i) => addDays(from, i)).filter((d) => d <= yesterday);

  if (input.keyExpiresOn) {
    const left = daysBetween(input.today, input.keyExpiresOn);
    if (left <= 14) {
      items.push({
        key: "api-key", level: "urgent",
        title: left < 0 ? "쿠팡 API 키가 만료됐어요" : `쿠팡 API 키가 ${left}일 뒤 만료돼요`,
        detail: "Wing에서 키를 다시 발급해 PC 프로그램 설정에 넣어야 주문을 계속 가져와요.",
        href: "/status", action: "확인하기",
      });
    }
  }

  if (input.dailyReports === null) {
    items.push({
      key: "setup-daily", level: "urgent", title: "일별 자료 저장 표가 아직 없어요",
      detail: "Supabase SQL Editor에서 daily_reports.sql을 한 번 실행해 주세요.", href: "/daily", action: "일별 장부",
    });
  } else {
    const has = (day: string, sources: Set<string>) => input.dailyReports!.some((r) => r.report_date === day && sources.has(r.source));
    const sold = new Set(input.orderDays);
    const noWing = recentDays.filter((d) => sold.has(d) && !has(d, WING_SOURCES));
    if (noWing.length) {
      items.push({
        key: "wing-file", level: "warn", title: `Wing 판매 파일이 없는 날 ${noWing.length}일`,
        detail: `${dayList(noWing)}. 지금은 주문 기준 잠정 금액이에요. Wing 판매분석에서 하루씩 내려받아 올려 주세요.`,
        href: "/daily#daily-upload", action: "파일 올리기",
      });
    }
    const noAds = recentDays.filter((d) => !has(d, AD_SOURCES));
    if (noAds.length) {
      items.push({
        key: "ads-file", level: "warn", title: `광고비 자료가 없는 날 ${noAds.length}일`,
        detail: `${dayList(noAds)}. 광고센터 일별 광고 보고서(또는 화면 CSV)를 올리면 광고비를 뺀 금액이 계산돼요.`,
        href: "/daily#daily-upload", action: "광고비 올리기",
      });
    }
  }

  if (input.missingSellingCost === null) {
    items.push({
      key: "setup-costs", level: "urgent", title: "판매비용 표가 아직 없어요",
      detail: "Supabase SQL Editor에서 selling_costs.sql을 한 번 실행해 주세요.", href: "/costs", action: "판매비용",
    });
  } else {
    const missing = new Set(input.missingSellingCost);
    const options = input.soldOptions.filter((o) => missing.has(o.vendorItemId));
    if (options.length) {
      items.push({
        key: "selling-cost", level: "warn", title: `판매비용이 없는 옵션 ${options.length}개`,
        detail: `${nameList(options)}. 로켓그로스 물류비·택배비는 쿠팡이 알려 주지 않아 직접 넣어야 마진이 계산돼요.`,
        href: optionHref(options[0].vendorItemId), action: "판매비용 넣기",
      });
    }
  }

  const withCost = new Set(input.optionsWithCost);
  const noCost = input.soldOptions.filter((o) => !withCost.has(o.vendorItemId));
  if (noCost.length) {
    items.push({
      key: "unit-cost", level: "warn", title: `원가가 없는 옵션 ${noCost.length}개`,
      detail: `${nameList(noCost)}. 개당 원가를 넣거나 재고 상품에 연결해 주세요.`,
      href: optionHref(noCost[0].vendorItemId), action: "원가 넣기",
    });
  }

  if (input.stock) {
    if (input.stock.unfinalizedPurchases > 0) {
      items.push({
        key: "purchase", level: "warn", title: `원가 확정을 기다리는 매입 ${input.stock.unfinalizedPurchases}건`,
        detail: "2차 결제(운임·기타 입고비)를 입력하고 원가를 확정해 주세요.", href: "/purchases", action: "매입·환율",
      });
    }
    const fxMissing = input.stock.purchases > 0 && input.stock.appliedRateRecent === false;
    if ((input.stock.purchases > 0 || (input.stock.linkedOptions ?? 0) > 0) && input.stock.appliedRateRecent === null) {
      items.push({
        key: "setup-cost-basis", level: "urgent", title: "원가 기준·일별 환율 표가 아직 없어요",
        detail: "Supabase SQL Editor에서 cost_basis.sql을 한 번 실행해 주세요. 매입 평균 원가와 일별 환율이 계산돼요.",
        href: "/purchases", action: "매입·환율",
      });
    }
    if (fxMissing) {
      items.push({
        key: "fx-daily", level: "warn", title: "오늘 적용 환율이 없어요",
        detail: "PC 프로그램이 매일 시장 환율을 가져와요. 꺼져 있었다면 매입·환율 화면의 일별 환율에서 오늘 환율을 직접 넣어 주세요.",
        href: FX_HREF, action: "환율 넣기",
      });
    }
    // 남해운송 주간 환율은 그 방식을 쓰는 사용자(최근 60일 안에 넣은 적 있음)에게만 묻는다.
    // 오늘 환율을 넣은 직후 이 알림이 새로 뜨면 헷갈리므로, 쓰지 않는 사용자에게는 띄우지 않는다.
    if (input.stock.purchases > 0 && input.stock.weeklyRateUsed && !input.stock.rateCoversToday && !fxMissing) {
      items.push({
        key: "weekly-rate", level: "warn", title: "이번 주 남해운송 주간 환율(재매입 예상 원가용)이 없어요",
        detail: "남해운송에 표시된 이번 주 적용환율을 넣으면 다음에 살 때의 예상 원가가 계산돼요. 이미 확정한 원가와 지난 마진은 바뀌지 않아요.",
        href: FX_HREF, action: "환율 넣기",
      });
    }
  }

  if (input.rgSettlement?.growthOrders && !input.rgSettlement.recentLines) {
    items.push({
      key: "rg-settlement", level: "warn", title: "로켓그로스 정산 리포트를 올리면 수수료·물류비가 실제 값으로 맞춰져요",
      detail: "Wing → 정산 → 로켓그로스 정산현황에서 판매 수수료 리포트와 입출고비/배송비 리포트를 받아 올려 주세요. 옵션별 실제 수수료율과 개당 물류비를 보여 드려요.",
      href: "/lab/rg-settlement", action: "리포트 올리기",
    });
  }

  if (input.fixedCosts) {
    if (input.fixedCosts.recurring === null) {
      items.push({
        key: "setup-recurring", level: "warn", title: "매달 나가는 돈 표가 아직 없어요",
        detail: "Supabase SQL Editor에서 recurring_expenses.sql을 한 번 실행하면 보험료·대출이자를 한 번만 등록해도 달마다 월 손익에 들어가요.",
        href: "/expenses#recurring", action: "비용 입력",
      });
    }
    // 이번 달에 판매가 있는데 고정지출이 하나도 없으면 순수익이 실제보다 크게 보인다(낮은 순위).
    const month = input.today.slice(0, 7);
    const sold = input.orderDays.some((d) => d.startsWith(month))
      || (input.dailyReports ?? []).some((r) => r.report_date.startsWith(month) && WING_SOURCES.has(r.source));
    if (sold && input.fixedCosts.expenses === 0 && (input.fixedCosts.recurring ?? 0) === 0) {
      items.push({
        key: "fixed-costs", level: "warn", title: "이번 달 고정지출이 하나도 없어요",
        detail: "보험료·대출이자·외부 광고비처럼 매달 나가는 돈을 넣어야 월 손익의 순수익이 맞아요. 매달 같은 금액이면 한 번만 등록하면 돼요.",
        href: "/expenses#recurring", action: "고정지출 넣기",
      });
    }
  }

  if (input.namhae) {
    const { openOrders, unlinkedProducts, moves } = input.namhae;
    if (openOrders > 0) {
      items.push({
        key: "namhae-orders", level: "warn", title: `매입으로 만들지 않은 남해운송 주문 ${openOrders}건`,
        detail: "PC 프로그램이 가져온 남해운송 주문이에요. 주문을 골라 매입을 만들면 수량·단가가 있는 칸은 미리 채워져요.",
        href: "/purchases#namhae", action: "매입 만들기",
      });
    }
    if (unlinkedProducts > 0) {
      items.push({
        key: "namhae-links", level: "warn", title: `재고 상품과 연결 안 된 남해운송 상품 ${unlinkedProducts}개`,
        detail: "한 번 연결해 두면 다음 매입부터 상품이 자동으로 골라지고, 남해운송 상태로 재고를 옮기라고 알려 드려요.",
        href: "/purchases#namhae-links", action: "연결하기",
      });
    }
    if (moves > 0) {
      items.push({
        key: "namhae-moves", level: "warn", title: `남해운송 상태에 맞춰 옮길 재고 ${moves}건`,
        detail: "남해운송 상태(예: 출고완료)와 재고 위치가 달라요. 확인하고 하나씩 눌러 옮겨 주세요.",
        href: "/inventory#namhae-moves", action: "재고 옮기기",
      });
    }
  }

  return items.sort((a, b) => Number(b.level === "urgent") - Number(a.level === "urgent"));
}

/** 오늘 자료는 아직 발행 전일 수 있어 과거 누락 알림과 구분한다. */
export function todayNeeds(sales: { revenue:number|null; tentative:boolean; waiting:string[];
  needsNewFullReport:boolean; advertising:number|null }) {
  const needs:string[]=[];
  if (sales.revenue===null || sales.tentative || sales.waiting.length || sales.needsNewFullReport) needs.push("Wing 판매");
  if (sales.advertising===null) needs.push("광고비");
  return needs;
}
