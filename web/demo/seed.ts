/**
 * 개발자 검토 모드의 가짜 장부 자료.
 *
 * - 오늘 날짜를 기준으로 약 90일치를 만든다. 같은 날짜에는 언제 만들어도 같은 자료가 나온다(날짜별 고정 난수).
 * - 줄 모양은 PC 수집기(collector/ledger/normalize.py)가 Supabase에 올리는 모양과 같다.
 *   판매자배송 주문 source 'api', 로켓그로스 주문 source 'rocket_growth_api'(order_item_key 'rg:{orderId}:{vendorItemId}', status '').
 * - 사용자가 직접 넣는 자료(Wing 파일·광고비·판매비용·원가·환율)는 일부러 몇 개 비워서 '입력이 필요해요' 알림이 보이게 한다.
 * - 쿠팡 매출내역(revenue-history)에는 로켓그로스 판매가 들어오지 않는다고 알려져 있어 판매자배송만 넣는다.
 *
 * 다른 파일을 가져오지 않는다(테스트와 샘플 파일 스크립트에서 Node로 바로 실행하기 위해).
 */

export type Row = Record<string, unknown>;
export type Channel = "seller" | "growth";

export type DemoOption = {
  vendorItemId: string;
  /** 등록상품ID. 반품 재판매 옵션은 없다. */
  productId: string | null;
  product: string;
  option: string;
  /** Wing 판매분석 파일의 옵션명. 반품 재판매 옵션은 쿠팡 내부 8자리 숫자. */
  wingOptionName: string;
  category: string;
  price: number;
  channel: Channel;
  /** 쿠팡 판매수수료율(%, 부가세 별도). 매출내역에 들어오는 판매자배송만. */
  feePct: number | null;
  weight: number;
};

const opt = (vendorItemId: string, productId: string | null, product: string, option: string, category: string,
  price: number, channel: Channel, feePct: number | null, weight: number, wingOptionName?: string): DemoOption =>
  ({ vendorItemId, productId, product, option, wingOptionName: wingOptionName ?? `${product}, ${option}`,
    category, price, channel, feePct, weight });

/** 판매 옵션. 반품 재판매 옵션은 원 상품과 같은 재고 상품(SKU)을 쓴다. */
export const DEMO_OPTIONS: DemoOption[] = [
  opt("87412300011", "13250011", "무소음 탁상시계", "화이트", "생활용품>시계>탁상시계", 18900, "seller", 10.8, 5),
  opt("87412300012", "13250011", "무소음 탁상시계", "블랙", "생활용품>시계>탁상시계", 18900, "seller", 10.8, 3),
  opt("87412300021", "13250021", "실리콘 주방 집게 2P", "그레이", "주방용품>조리도구>집게", 9900, "seller", 10.8, 4),
  opt("87412300031", "13250031", "대용량 수납 바구니", "L", "생활용품>수납>바구니", 24500, "seller", 7.8, 3),
  opt("87412300032", "13250031", "대용량 수납 바구니", "M", "생활용품>수납>바구니", 19800, "seller", 7.8, 2),
  opt("87412300051", "13250051", "극세사 욕실 발매트", "베이지 50x80", "생활용품>욕실>발매트", 12900, "seller", 7.8, 2),
  opt("87412300041", "13250041", "차량용 핸드폰 거치대", "블랙", "자동차용품>차량용 거치대", 15900, "growth", null, 6),
  opt("87412300042", null, "차량용 핸드폰 거치대", "블랙 (반품 재판매 최상)", "자동차용품>차량용 거치대", 14300, "growth", null, 1, "73074131"),
  opt("87412300043", null, "차량용 핸드폰 거치대", "블랙 (반품 재판매 상)", "자동차용품>차량용 거치대", 13500, "growth", null, 1, "73074132"),
  opt("87412300044", null, "차량용 핸드폰 거치대", "블랙 (반품 재판매 중)", "자동차용품>차량용 거치대", 11900, "growth", null, 1, "73074133"),
  opt("87412300061", "13250061", "스테인리스 텀블러 500ml", "실버", "주방용품>컵>텀블러", 21900, "growth", null, 4),
  opt("87412300062", null, "스테인리스 텀블러 500ml", "실버 (반품 재판매 상)", "주방용품>컵>텀블러", 18600, "growth", null, 1, "73088210"),
];

/** 수수료율이 바뀐 옵션(이 날부터 10.8%). 판매비용 화면의 '쿠팡 자료 기간' 확인용. */
const FEE_CHANGE = { vendorItemId: "87412300031", daysAgo: 30, pct: 10.8 };

export const DEMO_DAYS = 90;
const DAILY_REPORT_DAYS = 75;

export type DemoPlan = {
  today: string;
  /** Wing 판매 파일이 없는 날(알림에 보임) */
  missingWingDays: string[];
  /** 판매자배송 파일만 있고 로켓그로스 파일이 없는 날 */
  sellerOnlyDay: string;
  /** 광고비 자료가 없는 날 */
  missingAdDays: string[];
  /** 광고비가 예전 간단 CSV(ads_growth)로만 있는 날: 상품별 광고비가 없어 그날 광고비 전부가 '상품을 알 수 없는 광고비' */
  csvOnlyAdDays: string[];
};

export function demoPlan(today: string): DemoPlan {
  return {
    today,
    missingWingDays: [addDays(today, -1), addDays(today, -2), addDays(today, -6)],
    sellerOnlyDay: addDays(today, -9),
    missingAdDays: [addDays(today, -1), addDays(today, -4)],
    csvOnlyAdDays: [addDays(today, -3), addDays(today, -11), addDays(today, -12), addDays(today, -40)],
  };
}

// ---------- 날짜·난수 ----------

export function addDays(day: string, delta: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") + delta * 86_400_000).toISOString().slice(0, 10);
}
const pad = (n: number, width = 2) => String(n).padStart(width, "0");
/** 수집기의 to_kst_iso 와 같은 모양: 2026-12-13T14:05:00+09:00 */
export const kstIso = (day: string, hour: number, minute: number, second = 0) => `${day}T${pad(hour)}:${pad(minute)}:${pad(second)}+09:00`;
const kstFromMs = (ms: number) => {
  const d = new Date(ms + 9 * 3_600_000);
  return kstIso(d.toISOString().slice(0, 10), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
};
/** 파이썬 datetime.isoformat() 처럼 마이크로초까지 */
const kstIsoMicro = (ms: number) => kstFromMs(ms).replace("+09:00", `.${pad(ms % 1000, 3)}417+09:00`);
const weekday = (day: string) => (new Date(day + "T00:00:00Z").getUTCDay() + 6) % 7; // 월=0

export function rng(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
    weighted: (items: DemoOption[]) => {
      let roll = next() * items.reduce((s, o) => s + o.weight, 0);
      for (const item of items) if ((roll -= item.weight) < 0) return item;
      return items[items.length - 1];
    },
    uuid: () => Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join("")
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"),
  };
}

// ---------- 주문 세계 ----------

type Line = { option: DemoOption; quantity: number };
type SellerOrder = {
  orderId: string; shipmentBoxId: string; day: string; hour: number; minute: number; lines: Line[];
  discount: number; deliveryFee: number; outcome: "normal" | "cancel" | "early_return" | "late_return";
  confirmOn: string | null; claimOn: string | null; claimDoneOn: string | null;
};
type GrowthOrder = { orderId: string; day: string; paidAtMs: number; lines: Line[] };

const SELLER = DEMO_OPTIONS.filter((o) => o.channel === "seller");
const GROWTH = DEMO_OPTIONS.filter((o) => o.channel === "growth");
const ORDER_STATUS_BY_AGE = ["ACCEPT", "INSTRUCT", "DEPARTURE", "DELIVERING"];
const yymmdd = (day: string) => day.slice(2).replaceAll("-", "");

function sellerOrders(day: string): SellerOrder[] {
  const r = rng(`seller:${day}`);
  return Array.from({ length: r.int(2, 8) }, (_, idx) => {
    const lines: Line[] = [];
    for (let n = r.pick([1, 1, 1, 2]); lines.length < n;) {
      const option = r.weighted(SELLER);
      if (!lines.some((l) => l.option === option)) lines.push({ option, quantity: r.pick([1, 1, 1, 2, 3]) });
    }
    const roll = r.next();
    const outcome = roll < 0.06 ? "cancel" : roll < 0.09 ? "early_return" : roll < 0.11 ? "late_return" : "normal";
    const delivered = addDays(day, 4);
    let confirmOn: string | null = addDays(delivered, r.int(1, 7));
    let claimOn: string | null = null;
    let claimDoneOn: string | null = null;
    if (outcome === "cancel") { claimOn = addDays(day, r.int(0, 1)); claimDoneOn = claimOn; confirmOn = null; }
    if (outcome === "early_return") { claimOn = addDays(delivered, 1); claimDoneOn = addDays(claimOn, 4); confirmOn = null; }
    if (outcome === "late_return") { claimOn = addDays(confirmOn!, 2); claimDoneOn = addDays(claimOn, 4); }
    const orderId = `2100${yymmdd(day)}${pad(idx, 4)}`;
    return {
      orderId, shipmentBoxId: `6${yymmdd(day)}${pad(idx, 4)}`, day, hour: r.int(7, 23), minute: r.int(0, 59), lines,
      discount: r.next() < 0.15 ? 1000 : 0, deliveryFee: r.next() < 0.1 ? 3000 : 0, outcome, confirmOn, claimOn, claimDoneOn,
    };
  });
}

function growthOrders(day: string): GrowthOrder[] {
  const r = rng(`growth:${day}`);
  return Array.from({ length: r.pick([0, 1, 1, 2, 2, 3, 4]) }, (_, n) => {
    const option = r.weighted(GROWTH);
    const paidAtMs = Date.parse(kstIso(day, r.int(8, 22), r.int(0, 59), r.int(0, 59)));
    return { orderId: `9${yymmdd(day)}${pad(n)}${r.int(100, 999)}`, day, paidAtMs, lines: [{ option, quantity: r.pick([1, 1, 1, 2]) }] };
  });
}

export type DemoWorld = { today: string; nowMs: number; seller: SellerOrder[]; growth: GrowthOrder[] };

export function demoWorld(today: string, nowMs = Date.now()): DemoWorld {
  const nowKst = new Date(nowMs + 9 * 3_600_000);
  const nowHour = nowKst.toISOString().slice(0, 10) === today ? nowKst.getUTCHours() : 24;
  const seller: SellerOrder[] = [];
  const growth: GrowthOrder[] = [];
  for (let i = DEMO_DAYS; i >= 0; i--) {
    const day = addDays(today, -i);
    // 오늘 주문은 지금 시각 이전 것만. 로켓그로스 주문은 출고 뒤에 조회되므로 오늘 것은 없다.
    seller.push(...sellerOrders(day).filter((o) => day < today || o.hour < nowHour));
    if (day < today) growth.push(...growthOrders(day));
  }
  return { today, nowMs, seller, growth };
}

/** Wing 판매분석 하루치(판매방식별, 취소 뺀 순매출로 가정). 가짜 seed의 일별 자료와 샘플 파일이 같이 쓴다. */
export type WingLine = { option: DemoOption; amount: number; quantity: number; orders: number;
  grossAmount: number; grossQuantity: number; cancelAmount: number; cancelQuantity: number; instantCancelQuantity: number };

export function wingLines(world: DemoWorld, day: string, channel?: Channel): WingLine[] {
  const lines = new Map<string, WingLine>();
  const add = (option: DemoOption, quantity: number, amount: number, cancelled: boolean, instant: boolean) => {
    const line = lines.get(option.vendorItemId) ?? { option, amount: 0, quantity: 0, orders: 0, grossAmount: 0, grossQuantity: 0,
      cancelAmount: 0, cancelQuantity: 0, instantCancelQuantity: 0 };
    line.orders += 1;
    line.grossAmount += amount;
    line.grossQuantity += quantity;
    if (cancelled) {
      line.cancelAmount += amount;
      line.cancelQuantity += quantity;
      if (instant) line.instantCancelQuantity += quantity;
    } else {
      line.amount += amount;
      line.quantity += quantity;
    }
    lines.set(option.vendorItemId, line);
  };
  if (channel !== "growth") {
    for (const order of world.seller.filter((o) => o.day === day)) {
      for (const [i, line] of order.lines.entries()) {
        add(line.option, line.quantity, line.option.price * line.quantity - (i === 0 ? order.discount : 0),
          order.outcome === "cancel", order.outcome === "cancel");
      }
    }
  }
  if (channel !== "seller") {
    for (const order of world.growth.filter((o) => o.day === day)) {
      for (const line of order.lines) add(line.option, line.quantity, line.option.price * line.quantity, false, false);
    }
  }
  return [...lines.values()].sort((a, b) => a.option.vendorItemId.localeCompare(b.option.vendorItemId));
}

/** 광고센터 하루 광고비(원). 매출성장 광고(PA) 합계 = 간단형 CSV 의 그날 광고비 */
export function adSpend(day: string): number {
  return rng(`ads:${day}`).int(18, 65) * 1000 + rng(`ads-won:${day}`).int(0, 9) * 100;
}

/** 아직 팔리지 않은 새 옵션. 매출성장 광고만 하고 있어 상품별 손익에 '판매 없이 광고'로 보인다. */
export const AD_ONLY_OPTION: DemoOption = opt("87412300013", "13250011", "무소음 탁상시계", "핑크", "생활용품>시계>탁상시계", 18900, "seller", 10.8, 0);
const ADVERTISED = ["87412300011", "87412300031", "87412300041", "87412300061", AD_ONLY_OPTION.vendorItemId];

export type AdRow = { day: string; campaignId: number; campaign: string; group: string; option: DemoOption; converted: DemoOption;
  placement: string; keyword: string; impressions: number; clicks: number; spend: number; orders1: number; units1: number;
  revenue1: number; orders14: number; units14: number; revenue14: number; direct: boolean; campaignStart: string };

/** 매출성장 광고 보고서(일별) 하루치 줄: 하루 광고비(adSpend)를 캠페인·광고집행 옵션·노출 지면별로 나눈다. 합 = adSpend(day). */
export function adReportRows(day: string, today: string): AdRow[] {
  const options = new Map([...DEMO_OPTIONS, AD_ONLY_OPTION].map((o) => [o.vendorItemId, o]));
  const spend = adSpend(day);
  const r = rng(`ad-rows:${day}`);
  const parts = ADVERTISED.flatMap((id, i) => (["검색 영역", "비검색 영역"] as const).map((placement) => ({ id, i, placement })));
  const rows: AdRow[] = [];
  let left = spend;
  parts.forEach(({ id, i, placement }, n) => {
    const option = options.get(id)!;
    const share = n === parts.length - 1 ? left : Math.round((spend / parts.length) * (0.6 + r.next() * 0.8) / 10) * 10;
    const cost = Math.max(0, Math.min(left, share));
    left -= cost;
    const clicks = Math.round(cost / r.int(180, 320));
    const sells = option !== AD_ONLY_OPTION;
    const orders1 = sells && clicks > 20 && r.next() < 0.5 ? r.int(1, 2) : 0;
    const orders14 = orders1 + (sells && r.next() < 0.3 ? 1 : 0);
    const converted = !sells || r.next() < 0.8 ? option : options.get(ADVERTISED[(i + 1) % (ADVERTISED.length - 1)]) ?? option;
    rows.push({ day, campaignId: 104223910 + i, campaign: `${option.product} 매출성장`, group: "새 광고 그룹", option, converted,
      placement, keyword: placement === "검색 영역" ? option.product.split(" ").at(-1) ?? "-" : "-",
      impressions: clicks * r.int(60, 160), clicks, spend: cost, orders1, units1: orders1, revenue1: orders1 * converted.price,
      orders14, units14: orders14, revenue14: orders14 * converted.price, direct: converted === option,
      campaignStart: addDays(today, -120 + i * 7) });
  });
  return rows;
}

/** 광고 보고서 줄 → 장부가 저장하는 광고집행 옵션별 줄(daily-reports.ts parseDetailedAdvertising 과 같은 합치기) */
export function adProductItems(rows: AdRow[]) {
  const byId = new Map<string, { vendorItemId: string; name: string; amount: number; quantity: null; conversionRevenue1d: number;
    conversionRevenue14d: number; clicks: number; impressions: number }>();
  for (const row of rows) {
    const id = row.option.vendorItemId;
    const before = byId.get(id) ?? { vendorItemId: id, name: `${row.option.product}, ${row.option.option}`, amount: 0, quantity: null,
      conversionRevenue1d: 0, conversionRevenue14d: 0, clicks: 0, impressions: 0 };
    byId.set(id, { ...before, amount: before.amount + row.spend, conversionRevenue1d: before.conversionRevenue1d + row.revenue1,
      conversionRevenue14d: before.conversionRevenue14d + row.revenue14, clicks: before.clicks + row.clicks,
      impressions: before.impressions + row.impressions });
  }
  return [...byId.values()];
}

/** 신규 구매 고객 확보 광고(NCA) 하루 광고비. 거치대만, 사흘에 한 번. 전환매출 칸이 없는 보고서. */
export function ncaSpend(day: string): number {
  return weekday(day) % 3 === 0 ? rng(`nca:${day}`).int(3, 9) * 1000 : 0;
}

// ---------- 표 줄 만들기 (수집기 모양) ----------

export type DemoSeed = {
  plan: DemoPlan;
  /** 넣는 순서대로 (표, 줄). 관리자 권한으로 넣는다(수집기 service_role 과 같음). */
  tables: [string, Row[]][];
  /** 사용자가 화면에서 하는 것처럼 로그인 사용자로 부르는 재고 함수들. */
  stockCalls: (lots: (purchase: string) => Promise<{ id: string; sku: string }[]>, sales: () => Promise<{ sale_key: string; vendor_item_id: string; recognition_date: string; quantity: number }[]>)
    => AsyncGenerator<[string, Row]>;
  /** 재고 상품이 생긴 뒤에 넣는 표(남해운송 상품 ↔ 재고 상품 연결). */
  lateTables: [string, Row[]][];
};

/**
 * 남해운송 주문 상품(수집기가 namhae_order_items 에 올리는 모양). 수량·위안 단가 칸 이름은 아직 추정이라
 * 일부 주문은 그 칸이 비어 있다(사용자가 직접 넣거나 엑셀을 올리는 경우).
 * - NH26110041: 매입 1과 연결, 배송완료(재고는 이미 국내·로켓그로스) → 옮길 것 없음
 * - NH26120007: 매입 2와 연결. 시계 출고완료(재고는 중국 창고 → 운송 중 제안), 텀블러 입고완료(주문 완료 → 중국 창고 제안, 단가는 합계 ÷ 수량)
 * - NH26120015: 아직 매입 없음, 수량·단가 있음. 텀블러(새 공장)는 재고 상품과 연결 안 됨
 * - NH26120021: 아직 매입 없음, 수량·단가 없음(엑셀 샘플에 있음). 실리콘 패드는 상품코드가 없고 연결 안 됨
 */
export const NAMHAE_DEMO_ITEMS = [
  { order_no: "NH26110041", pro_no: "1", product_code: "NH-CLOCK-WH", product_name: "무소음 탁상시계", option_text: "화이트", product_status: "배송완료", quantity: 60, unit_price_cny: "28.5", price_from_total: false },
  { order_no: "NH26110041", pro_no: "2", product_code: "NH-HOLDER", product_name: "차량용 핸드폰 거치대", option_text: "블랙", product_status: "배송완료", quantity: 80, unit_price_cny: "14.2", price_from_total: false },
  { order_no: "NH26110041", pro_no: "3", product_code: "NH-TUMBLER", product_name: "스테인리스 텀블러 500ml", option_text: "실버", product_status: "배송완료", quantity: 40, unit_price_cny: "31", price_from_total: false },
  { order_no: "NH26120007", pro_no: "1", product_code: "NH-CLOCK-WH", product_name: "무소음 탁상시계", option_text: "화이트", product_status: "출고완료", quantity: 50, unit_price_cny: "29", price_from_total: false },
  { order_no: "NH26120007", pro_no: "2", product_code: "NH-TUMBLER", product_name: "스테인리스 텀블러 500ml", option_text: "실버", product_status: "입고완료", quantity: 30, unit_price_cny: "30.5", price_from_total: true },
  { order_no: "NH26120015", pro_no: "1", product_code: "NH-CLOCK-WH", product_name: "무소음 탁상시계", option_text: "화이트", product_status: "입고완료", quantity: 40, unit_price_cny: "28.8", price_from_total: false },
  { order_no: "NH26120015", pro_no: "2", product_code: "NH-TB-500S", product_name: "스테인리스 텀블러 500ml (새 공장)", option_text: "실버", product_status: "입고대기", quantity: 24, unit_price_cny: "29.9", price_from_total: false },
  { order_no: "NH26120021", pro_no: "1", product_code: "NH-HOLDER", product_name: "차량용 핸드폰 거치대", option_text: "블랙", product_status: "입고대기", quantity: null, unit_price_cny: null, price_from_total: null },
  { order_no: "NH26120021", pro_no: "2", product_code: "", product_name: "차량용 거치대 실리콘 패드", option_text: null, product_status: "입고대기", quantity: null, unit_price_cny: null, price_from_total: null },
] as const;

/** 엑셀 샘플에 들어가는 NH26120021 의 수량·위안 단가(API 에는 없음). */
export const NAMHAE_DEMO_EXCEL_VALUES: Record<string, { quantity: number; unitCny: string }> = {
  "NH26120021/1": { quantity: 70, unitCny: "13.9" },
  "NH26120021/2": { quantity: 150, unitCny: "1.2" },
};

const weekBounds = (day: string) => {
  const start = addDays(day, -weekday(day));
  return [start, addDays(start, 6)] as const;
};

export function buildDemoSeed(today: string, userId: string, nowMs = Date.now()): DemoSeed {
  const plan = demoPlan(today);
  const world = demoWorld(today, nowMs);
  const start = addDays(today, -DEMO_DAYS);
  const lastRunMs = nowMs - 12 * 60_000;
  const updatedAt = kstIsoMicro(lastRunMs);
  const feePct = (option: DemoOption, day: string) =>
    option.vendorItemId === FEE_CHANGE.vendorItemId && day >= addDays(today, -FEE_CHANGE.daysAgo) ? FEE_CHANGE.pct : option.feePct!;

  // 주문
  const orders: Row[] = [];
  for (const o of world.seller) {
    const age = Math.round((Date.parse(today) - Date.parse(o.day)) / 86_400_000);
    const status = age < ORDER_STATUS_BY_AGE.length ? ORDER_STATUS_BY_AGE[age] : "FINAL_DELIVERY";
    for (const line of o.lines) {
      orders.push({
        order_item_key: `${o.shipmentBoxId}:${line.option.vendorItemId}`, order_id: o.orderId, shipment_box_id: o.shipmentBoxId,
        vendor_item_id: line.option.vendorItemId, product_name: `${line.option.product}, ${line.option.option}`,
        ordered_at: kstIso(o.day, o.hour, o.minute), status, quantity: line.quantity,
        order_amount: line.option.price * line.quantity, source: "api", updated_at: updatedAt,
      });
    }
  }
  for (const o of world.growth) {
    for (const line of o.lines) {
      orders.push({
        order_item_key: `rg:${o.orderId}:${line.option.vendorItemId}`, order_id: o.orderId, shipment_box_id: `rg:${o.orderId}`,
        vendor_item_id: line.option.vendorItemId, product_name: `${line.option.product} ${line.option.option}`,
        ordered_at: kstFromMs(o.paidAtMs), status: "", quantity: line.quantity,
        order_amount: line.option.price * line.quantity, source: "rocket_growth_api", updated_at: updatedAt,
      });
    }
  }

  // 취소·반품
  const claims: Row[] = [];
  for (const o of world.seller) {
    if (!o.claimOn || o.claimOn > today) continue;
    const cancel = o.outcome === "cancel";
    const done = o.claimDoneOn !== null && o.claimDoneOn <= today;
    const receiptId = `5${o.orderId.slice(4)}`;
    for (const line of o.lines) {
      claims.push({
        claim_key: `${receiptId}:${line.option.vendorItemId}`, receipt_id: receiptId, order_id: o.orderId,
        vendor_item_id: line.option.vendorItemId, claim_type: cancel ? "CANCEL" : "RETURN",
        claim_status: cancel ? "CANCEL_COMPLETED" : done ? "RETURNS_COMPLETED" : "RETURNS_UNCHECKED",
        quantity: line.quantity, created_at: kstIso(o.claimOn, 12, 0), source: "api", updated_at: updatedAt,
      });
    }
  }

  // 매출내역(구매확정 = 매출인식). 쿠팡은 어제까지만 준다.
  const sales: Row[] = [];
  const feeRates = new Map<string, Row>();
  const weeks = new Map<string, { end: string; sale: number; fee: number; settle: number }>();
  for (const o of world.seller) {
    const events: ["SALE" | "REFUND", string, 1 | -1][] = [];
    if (o.confirmOn && o.confirmOn < today) events.push(["SALE", o.confirmOn, 1]);
    if (o.outcome === "late_return" && o.claimDoneOn && o.claimDoneOn < today) events.push(["REFUND", o.claimDoneOn, -1]);
    for (const [saleType, recognized, sign] of events) {
      const [weekStart, weekEnd] = weekBounds(recognized);
      const settlementDate = addDays(weekEnd, 15);
      const week = weeks.get(weekStart) ?? { end: weekEnd, sale: 0, fee: 0, settle: 0 };
      const base = { order_id: o.orderId, sale_type: saleType, sale_date: o.day, recognition_date: recognized,
        settlement_date: settlementDate, source: "api", updated_at: updatedAt };
      let discountLeft = o.discount;
      for (const line of o.lines) {
        const saleAmount = line.option.price * line.quantity;
        const discount = discountLeft;
        discountLeft = 0;
        const pct = feePct(line.option, o.day);
        const fee = Math.round((saleAmount - discount) * pct / 100);
        const vat = Math.round(fee * 0.1);
        const settlement = saleAmount - discount - fee - vat;
        sales.push({ ...base, sale_key: `${o.orderId}:${saleType}:${line.option.vendorItemId}:${recognized}`,
          vendor_item_id: line.option.vendorItemId, product_name: `${line.option.product}, ${line.option.option}`,
          quantity: sign * line.quantity, sale_amount: sign * saleAmount, seller_discount: sign * discount,
          service_fee: sign * (fee + vat), settlement_amount: sign * settlement });
        week.sale += sign * (saleAmount - discount);
        week.fee += sign * (fee + vat);
        week.settle += sign * settlement;
        if (saleType === "SALE") {
          const key = `${line.option.vendorItemId}|${pct}`;
          const prev = feeRates.get(key);
          feeRates.set(key, { vendor_item_id: line.option.vendorItemId, fee_pct: pct,
            first_seen: prev && String(prev.first_seen) < o.day ? prev.first_seen : o.day,
            last_seen: prev && String(prev.last_seen) > o.day ? prev.last_seen : o.day, source: "api", updated_at: updatedAt });
        }
      }
      if (o.deliveryFee) {
        const fee = Math.round(o.deliveryFee * 0.03);
        const vat = Math.round(fee * 0.1);
        sales.push({ ...base, sale_key: `${o.orderId}:${saleType}:DELIVERY:${recognized}`, vendor_item_id: "DELIVERY",
          product_name: "배송비", quantity: 0, sale_amount: sign * o.deliveryFee, seller_discount: 0,
          service_fee: sign * (fee + vat), settlement_amount: sign * (o.deliveryFee - fee - vat) });
        week.sale += sign * o.deliveryFee;
        week.fee += sign * (fee + vat);
        week.settle += sign * (o.deliveryFee - fee - vat);
      }
      weeks.set(weekStart, week);
    }
  }
  const payouts: Row[] = [...weeks.entries()].sort().map(([from, w]) => {
    const payOn = addDays(w.end, 15);
    return { payout_key: `WEEKLY:${payOn}:${from}`, settlement_type: "WEEKLY", settlement_date: payOn, recognition_from: from,
      recognition_to: w.end, total_sale: w.sale, service_fee: w.fee, deduction_amount: 0, final_amount: w.settle,
      status: payOn <= today ? "DONE" : "SUBJECT", source: "api", updated_at: updatedAt };
  });

  // 상품 목록(수집기가 주문·매출을 볼 때마다 갱신)
  const seen = new Map<string, { name: string; last: string }>();
  for (const row of [...orders, ...sales]) {
    const id = String(row.vendor_item_id);
    if (id === "DELIVERY") continue;
    const day = String(row.ordered_at ?? row.recognition_date).slice(0, 10);
    const prev = seen.get(id);
    if (!prev || prev.last <= day) seen.set(id, { name: String(row.product_name), last: day });
  }
  const products: Row[] = [...seen].map(([id, p]) => ({ vendor_item_id: id, product_name: p.name, first_seen: start,
    last_seen: addDays(p.last, 14) > today ? today : addDays(p.last, 14) }));

  // 로켓그로스 재고
  const rgInventory: Row[] = GROWTH.map((option, i) => ({
    vendor_item_id: option.vendorItemId, external_sku_id: String(10_010_000 + i),
    orderable_quantity: [42, 3, 2, 0, 27, 1][i] ?? 5,
    sales_last_30_days: world.growth.filter((o) => o.day > addDays(today, -30))
      .flatMap((o) => o.lines).filter((l) => l.option === option).reduce((s, l) => s + l.quantity, 0),
    source: "api", updated_at: updatedAt,
  }));

  // 일별 자료(Wing 상품별 판매 파일·광고비 CSV). 최근 며칠은 일부러 비운다.
  const dailyReports: Row[] = [];
  const reportItems = (lines: WingLine[], channel: Channel | undefined) => lines.map((l) => ({
    vendorItemId: l.option.vendorItemId, name: l.option.wingOptionName,
    ...(channel ? { channel } : { channel: l.option.channel }), amount: l.amount, quantity: l.quantity,
  }));
  for (let i = DAILY_REPORT_DAYS; i >= 1; i--) {
    const day = addDays(today, -i);
    const savedAt = kstIso(addDays(day, 1), 9 + (i % 3), 10 + (i % 40));
    const push = (source: string, items: ReturnType<typeof reportItems>) => dailyReports.push({
      owner_id: userId, report_date: day, source, amount: items.reduce((s, x) => s + x.amount, 0),
      quantity: items.reduce((s, x) => s + x.quantity, 0), sales_items: items, saved_at: savedAt });
    if (day === plan.sellerOnlyDay) push("wing_seller", reportItems(wingLines(world, day, "seller"), "seller"));
    else if (!plan.missingWingDays.includes(day)) push("wing_products", reportItems(wingLines(world, day), undefined));
    const adRow = (source: string, amount: number, items: unknown[] | null) => dailyReports.push({ owner_id: userId, report_date: day,
      source, amount, quantity: null, sales_items: items, saved_at: savedAt });
    if (plan.csvOnlyAdDays.includes(day)) {
      adRow("ads_growth", adSpend(day), null);
    } else if (!plan.missingAdDays.includes(day)) {
      // 광고센터 일별 상세 보고서: 그날 합계(ads_pa)와 광고집행 옵션별 줄(ads_products_pa), 합이 같다.
      const items = adProductItems(adReportRows(day, today));
      adRow("ads_pa", adSpend(day), null);
      adRow("ads_products_pa", items.reduce((s, x) => s + x.amount, 0), items);
      const nca = ncaSpend(day);
      if (nca > 0) {
        adRow("ads_nca", nca, null);
        adRow("ads_products_nca", nca, [{ vendorItemId: "87412300041", name: "차량용 핸드폰 거치대, 블랙", amount: nca, quantity: null,
          conversionRevenue1d: null, conversionRevenue14d: null, clicks: Math.round(nca / 250), impressions: Math.round(nca / 250) * 90 }]);
      }
    }
  }

  // 사용자가 넣은 판매비용(일부 옵션은 비워 둠: 발매트, 거치대 반품 상·중, 텀블러 반품 상)
  const rule = (id: string, from: string, fee: number | null, logistics: number, packing: number, vatExcluded: boolean, memo: string) =>
    ({ vendor_item_id: id, effective_from: from, fee_pct: fee, logistics_won: logistics, packing_won: packing,
      vat_excluded: vatExcluded, memo, saved_at: kstIso(addDays(today, -40), 21, 5) });
  const costRules: Row[] = [
    rule("87412300011", "2000-01-01", null, 3000, 300, false, "택배 계약 3,000원"),
    rule("87412300012", "2000-01-01", null, 3000, 300, false, "택배 계약 3,000원"),
    rule("87412300021", "2000-01-01", null, 3000, 200, false, "택배 계약 3,000원"),
    rule("87412300031", "2000-01-01", null, 3000, 500, false, "택배 계약 3,000원"),
    rule("87412300031", addDays(today, -20), null, 3300, 500, false, "택배비 인상"),
    rule("87412300032", "2000-01-01", null, 3000, 500, false, "택배 계약 3,000원"),
    rule("87412300041", "2000-01-01", 10.8, 2650, 0, true, "Wing 입출고/배송 비용 계산기"),
    rule("87412300042", "2000-01-01", 10.8, 2650, 0, true, "반품 재판매 최상"),
    rule("87412300061", "2000-01-01", 10.8, 3100, 0, true, "Wing 입출고/배송 비용 계산기"),
  ];

  // 직접 입력한 원가(재고에 연결된 옵션과 발매트는 없음)
  const productCosts: Row[] = [
    { vendor_item_id: "87412300012", unit_cost: 7200, effective_from: "2000-01-01" },
    { vendor_item_id: "87412300021", unit_cost: 3100, effective_from: "2000-01-01" },
    { vendor_item_id: "87412300031", unit_cost: 9800, effective_from: "2000-01-01" },
    { vendor_item_id: "87412300031", unit_cost: 10400, effective_from: addDays(today, -25) },
    { vendor_item_id: "87412300032", unit_cost: 7900, effective_from: "2000-01-01" },
  ];

  const expenses: Row[] = [];
  for (let m = 0; m < 3; m++) {
    const first = `${addDays(today, -31 * m).slice(0, 7)}-0`;
    expenses.push(
      { expense_date: first + "3", category: "포장재", amount: 86_000 + m * 4_000, memo: "박스·뽁뽁이" },
      { expense_date: first + "5", category: "기타", amount: 33_000, memo: "택배 프린터 라벨" },
    );
  }
  // 단계 3 월 손익: 외부 광고비, 예전 방식 쿠팡 광고비(광고센터 광고비가 있는 달이라 줄이 그어짐),
  // 지난달 자동차 보험은 매달 항목과 같은 이름으로 다른 금액을 넣어 '직접 넣은 금액'이 쓰이게 한다.
  const thisMonth = today.slice(0, 7);
  const lastMonth = addDays(`${thisMonth}-01`, -1).slice(0, 7);
  expenses.push(
    { expense_date: `${thisMonth}-02`, category: "외부 광고비", amount: 150_000, memo: "네이버 검색광고" },
    { expense_date: `${lastMonth}-04`, category: "외부 광고비", amount: 120_000, memo: "네이버 검색광고" },
    { expense_date: `${thisMonth}-01`, category: "광고비", amount: 80_000, memo: "쿠팡 광고 (예전 방식으로 직접 입력)" },
    { expense_date: `${lastMonth}-25`, category: "보험료", amount: 131_500, memo: "자동차 보험" },
  );
  const expenseRows = expenses.filter((e) => String(e.expense_date) <= today);

  // 매달 나가는 돈(recurring_expenses.sql): 보험료·대출이자, 지난달로 끝난 화재보험
  const monthBack = (n: number) => addDays(`${thisMonth}-01`, -1 - 31 * (n - 1)).slice(0, 7);
  const recurringExpenses: Row[] = [
    { category: "보험료", name: "자동차 보험", amount: 128_000, start_month: monthBack(3), end_month: null, day_of_month: 25, memo: "카드 자동이체" },
    { category: "대출이자", name: "사업자 대출 이자", amount: 412_000, start_month: monthBack(3), end_month: null, day_of_month: 10, memo: null },
    { category: "보험료", name: "창고 화재보험", amount: 35_000, start_month: monthBack(3), end_month: lastMonth, day_of_month: 5, memo: null },
  ];

  const namhae: Row[] = [
    { order_no: "NH26110041", order_status: "배송완료", shipping_amount: 185_000, shipping_payment_status: "Y", updated_at: updatedAt, ordered_on: addDays(today, -46) },
    { order_no: "NH26120007", order_status: "출고완료", shipping_amount: null, shipping_payment_status: "N", updated_at: updatedAt, ordered_on: addDays(today, -6) },
    { order_no: "NH26120015", order_status: "입고완료", shipping_amount: null, shipping_payment_status: "N", updated_at: updatedAt, ordered_on: addDays(today, -3) },
    { order_no: "NH26120021", order_status: "입고대기", shipping_amount: null, shipping_payment_status: "N", updated_at: updatedAt, ordered_on: addDays(today, -1) },
  ];
  const namhaeItems: Row[] = NAMHAE_DEMO_ITEMS.map((item) => ({ ...item, shop_order_no: `CP-${item.order_no.slice(2)}-${item.pro_no}`,
    item_url: item.product_code ? `https://detail.1688.com/offer/demo-${item.product_code.toLowerCase()}.html` : null,
    status_changed_at: null, updated_at: updatedAt }));
  const namhaeLinks: Row[] = [
    { product_code: "NH-CLOCK-WH", sku: "CLOCK-WH", memo: "무소음 탁상시계" },
    { product_code: "NH-HOLDER", sku: "HOLDER-01", memo: "차량용 핸드폰 거치대" },
    { product_code: "NH-TUMBLER", sku: "TUMBLER-500", memo: "스테인리스 텀블러 500ml" },
  ];

  // 수집 이력: 1시간마다, 한 번은 실패
  const runs: Row[] = Array.from({ length: 30 }, (_, i) => {
    const startedMs = lastRunMs - i * 3_600_000;
    const failed = i === 7;
    const r = rng(`run:${i}:${today}`);
    return {
      run_id: r.uuid().replaceAll("-", ""), mode: "live", started_at: kstFromMs(startedMs),
      finished_at: kstFromMs(startedMs + r.int(40, 140) * 1000), status: failed ? "failed" : "success",
      window_from: addDays(today, -14), window_to: today,
      counts_json: failed ? null : { orders: r.int(30, 60), claims: r.int(1, 5), cancels: r.int(0, 3), sales: r.int(20, 50),
        payouts: 4, rocket_growth_orders: r.int(8, 25), growth_stock: GROWTH.length, option_fee_rates: feeRates.size },
      error: failed ? "쿠팡 서버가 잠시 응답하지 않았어요(500). 다음 수집 때 다시 가져와요." : null,
    };
  });
  const appState: Row[] = [
    { key: "mode", value: "live", updated_at: updatedAt },
    { key: "key_expires_on", value: addDays(today, 10), updated_at: updatedAt },
  ];

  const tables: [string, Row[]][] = [
    ["orders", orders], ["claims", claims], ["sales", sales], ["payouts", payouts], ["products", products],
    ["rg_inventory", rgInventory], ["option_fee_rates", [...feeRates.values()]], ["option_cost_rules", costRules],
    ["product_costs", productCosts], ["expenses", expenseRows], ["namhae_orders", namhae], ["namhae_order_items", namhaeItems], ["daily_reports", dailyReports],
    ["sync_runs", runs], ["app_state", appState], ["recurring_expenses", recurringExpenses],
  ];

  async function* stockCalls(lotsOf: (purchase: string) => Promise<{ id: string; sku: string }[]>,
    unallocated: () => Promise<{ sale_key: string; vendor_item_id: string; recognition_date: string; quantity: number }[]>): AsyncGenerator<[string, Row]> {
    const r = rng(`stock:${today}`);
    yield ["stock_save_product", { p_sku: "CLOCK-WH", p_name: "무소음 탁상시계 화이트", p_safety: 10 }];
    yield ["stock_save_product", { p_sku: "HOLDER-01", p_name: "차량용 핸드폰 거치대 블랙", p_safety: 15 }];
    yield ["stock_save_product", { p_sku: "TUMBLER-500", p_name: "스테인리스 텀블러 500ml 실버", p_safety: 8 }];
    const link = (id: string, sku: string, channel: string, price: number, fee: string, selling: number) =>
      ["stock_save_option", { p_id: id, p_sku: sku, p_channel: channel, p_price: price, p_fee: fee, p_selling_cost: selling }] as [string, Row];
    yield link("87412300011", "CLOCK-WH", "domestic", 18900, "10.8", 3300);
    for (const id of ["87412300041", "87412300042", "87412300043", "87412300044"]) {
      yield link(id, "HOLDER-01", "growth", DEMO_OPTIONS.find((o) => o.vendorItemId === id)!.price, "10.8", 2650);
    }
    yield link("87412300061", "TUMBLER-500", "growth", 21900, "10.8", 3100);
    yield link("87412300062", "TUMBLER-500", "growth", 18600, "10.8", 3100);

    // 지난 8주 환율. 이번 주는 일부러 비워 '이번 주 적용환율' 알림이 보이게 한다.
    const thisMonday = addDays(today, -weekday(today));
    for (let w = 8; w >= 1; w--) {
      yield ["stock_save_rate", { p_from: addDays(thisMonday, -7 * w), p_rate: (196 + r.int(0, 900) / 100).toFixed(2), p_source: "남해운송 적용환율" }];
    }

    // 매입 1: 원가 확정, 창고 입고까지
    const first = r.uuid();
    const firstLines = [{ sku: "CLOCK-WH", quantity: 60, unit_cny: "28.5" }, { sku: "HOLDER-01", quantity: 80, unit_cny: "14.2" },
      { sku: "TUMBLER-500", quantity: 40, unit_cny: "31" }];
    const firstRate = 201.35;
    const goods = Math.round(firstLines.reduce((s, l) => s + l.quantity * Number(l.unit_cny), 0) * firstRate);
    yield ["stock_create_purchase", { p_id: first, p_supplier: "이우 생활잡화 도매", p_purchase_on: addDays(today, -45),
      p_namhae: "NH26110041", p_deposit_on: addDays(today, -46), p_paid_on: addDays(today, -45), p_rate: String(firstRate),
      p_goods: goods, p_fee: Math.round(goods * 0.03), p_lines: firstLines }];
    yield ["stock_finalize_purchase", { p_id: first, p_paid_on: addDays(today, -30), p_freight: 185_000, p_other: 12_000, p_basis: "quantity" }];
    for (const lot of await lotsOf(first)) {
      const to = lot.sku === "CLOCK-WH" ? "domestic" : "growth";
      for (const [from, dest] of [["ordered", "china"], ["china", "transit"], ["transit", to]]) {
        const qty = firstLines.find((l) => l.sku === lot.sku)!.quantity;
        yield ["stock_move", { p_id: r.uuid(), p_lot: lot.id, p_kind: "transfer", p_from: from, p_to: dest, p_qty: qty, p_memo: null }];
      }
    }
    // 판매 출고 연결: 탁상시계 화이트의 판매 중 최근 것 몇 개는 일부러 남긴다.
    const pending = (await unallocated()).filter((s) => s.vendor_item_id === "87412300011")
      .sort((a, b) => a.recognition_date.localeCompare(b.recognition_date));
    let units = 0;
    for (const sale of pending.slice(0, Math.max(0, pending.length - 4))) {
      if (sale.recognition_date < addDays(today, -28) || (units += sale.quantity) > 45) continue;
      yield ["stock_record_sale", { p_id: r.uuid(), p_sale_key: sale.sale_key, p_lot: null }];
    }

    // 매입 2: 원가 확정 전(2차 결제 대기)
    const second = r.uuid();
    const secondLines = [{ sku: "CLOCK-WH", quantity: 50, unit_cny: "29" }, { sku: "TUMBLER-500", quantity: 30, unit_cny: "30.5" }];
    const secondGoods = Math.round(secondLines.reduce((s, l) => s + l.quantity * Number(l.unit_cny), 0) * 203.1);
    yield ["stock_create_purchase", { p_id: second, p_supplier: "이우 생활잡화 도매", p_purchase_on: addDays(today, -5),
      p_namhae: "NH26120007", p_deposit_on: null, p_paid_on: addDays(today, -5), p_rate: "203.1",
      p_goods: secondGoods, p_fee: Math.round(secondGoods * 0.03), p_lines: secondLines }];
    for (const lot of (await lotsOf(second)).filter((l) => l.sku === "CLOCK-WH")) {
      yield ["stock_move", { p_id: r.uuid(), p_lot: lot.id, p_kind: "transfer", p_from: "ordered", p_to: "china", p_qty: 50, p_memo: null }];
    }
  }

  return { plan, tables, stockCalls, lateTables: [["namhae_product_links", namhaeLinks]] };
}
