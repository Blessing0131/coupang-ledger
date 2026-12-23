// 네이버 결제일 자료를 쿠팡 달력과 같은 칸(순판매량·순매출·판매 마진·광고비·광고 차감 마진)으로 바꾼다.
// 화면과 시험이 함께 쓰므로 DOM을 쓰지 않는다. 모르는 비용은 0원으로 채우지 않는다.
const finite = Number.isFinite;
const costLabels = { goods: "매입원가", fee: "수수료", shipping: "택배비", extra: "기타 비용" };

export function naverDay(day, stale = false) {
  const sold = day.quantity !== 0 || day.amount !== 0;
  // 판매가 없는 날은 나간 택배가 없으므로 택배비·기타를 비워 두어도 0원으로 본다.
  const costs = {
    goods: day.goods,
    fee: day.fee,
    shipping: day.shipping ?? (sold ? null : 0),
    extra: day.extra ?? 0,
  };
  const missing = Object.keys(costs).filter((key) => !finite(costs[key]));
  const margin = missing.length ? null : day.amount - costs.goods - costs.fee - costs.shipping - costs.extra;
  const ad = finite(day.ad) ? day.ad : null;
  const notes = [];
  if (missing.length) notes.push(missing.map((key) => costLabels[key]).join("·") + " 미입력");
  if (ad === null) notes.push("광고비 미입력");
  if (stale) notes.push("최근 조회 실패 · 이전 자료");
  if (day.review) notes.push("취소·반품 또는 옵션 확인");
  if (day.open) notes.push("구매확정 전 주문 · 반품되면 줄어듦");
  if (day.estimatedFee) notes.push("수수료는 네이버 예상값");
  return {
    date: day.date, quantity: day.quantity, amount: day.amount, margin, ad,
    net: finite(margin) && ad !== null ? margin - ad : null,
    costs, missing, notes, list: day.list ?? [], api: !!day.api,
  };
}

function total(values) {
  return values.length && values.every(finite) ? values.reduce((a, b) => a + b, 0) : null;
}

// 쿠팡 달력의 ledgerTotals와 같은 모양. 하루라도 마진이나 광고비를 모르면 합계 마진은 비운다.
export function naverTotals(days) {
  const ads = days.filter((d) => d.ad !== null);
  const margin = total(days.map((d) => d.margin));
  const missingAd = days.length - ads.length;
  const ad = total(ads.map((d) => d.ad));
  return {
    quantity: total(days.map((d) => d.quantity)),
    amount: total(days.map((d) => d.amount)),
    margin, ad,
    net: finite(margin) && !missingAd ? margin - ad : null,
    salesCount: days.length, adCount: ads.length, adOnly: 0, missingAd,
    missingMargin: days.filter((d) => !finite(d.margin)).length,
    pricedMargin: total(days.filter((d) => finite(d.margin)).map((d) => d.margin)),
    pricedCount: days.filter((d) => finite(d.margin)).length,
  };
}

// 결제일 목록에서 보이는 달의 날짜만 고른다. 오늘 뒤 날짜는 넣지 않는다.
export function naverMonth(days, month, today, outstanding = []) {
  const stale = new Set(outstanding);
  return days
    .filter((d) => d.date.startsWith(month) && d.date <= today)
    .map((d) => naverDay(d, stale.has(d.date)))
    .sort((a, b) => a.date.localeCompare(b.date));
}
