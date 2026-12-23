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

// 쿠팡+네이버 하루 합계. cp는 쿠팡 달력의 하루 합계(ledgerTotals), nv는 naverDay 결과다.
// 그날 자료가 있는 판매처만 더하고, 한 곳이라도 마진·광고비를 모르면 합계도 비운다.
export function combinedDay(date, cp, nv) {
  const hasCp = !!cp && (cp.salesCount > 0 || cp.adCount > 0);
  const parts = [];
  const notes = [];
  if (hasCp) {
    parts.push({ quantity: cp.quantity, amount: cp.amount, margin: cp.salesCount ? cp.margin : null,
      ad: cp.missingAd || !cp.adCount ? null : cp.ad });
    if (!cp.salesCount) notes.push("쿠팡 판매 자료 없음");
    else if (!finite(cp.margin)) notes.push("쿠팡 마진 대기");
    if (cp.missingAd || !cp.adCount) notes.push("쿠팡 광고비 대기");
  } else notes.push("쿠팡 자료 없음");
  if (nv) {
    parts.push(nv);
    notes.push(...nv.notes.map((note) => "네이버 " + note));
  } else notes.push("네이버 자료 없음");
  if (!parts.length) return null;
  const known = (key) => {
    const values = parts.map((p) => p[key]).filter(finite);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  const all = (key) => total(parts.map((p) => p[key]));
  const margin = all("margin");
  const ad = all("ad");
  return {
    date, quantity: known("quantity"), amount: known("amount"), margin, ad,
    net: finite(margin) && finite(ad) ? margin - ad : null,
    notes, cp: hasCp ? parts[0] : null, nv: nv ?? null,
  };
}

// 엑셀에서 복사한 표를 읽는다. 한 줄은 상품번호·옵션번호·원가(·적용일) 또는 상품번호/옵션번호·원가(·적용일).
export function parseUnitCosts(text, products) {
  const known = new Map(products.map((p) => [p.id, p]));
  const rows = [], errors = [];
  for (const [index, line] of text.replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const cells = line.split(line.includes("\t") ? "\t" : ",").map((v) => v.trim());
    if (!/^\d/.test(cells[0])) {
      if (index > 0) errors.push(`${index + 1}행 · 상품번호를 확인하세요`);
      continue; // 첫 줄 제목
    }
    const joined = cells[0].includes("/");
    const id = joined ? cells.shift().replace(/\s/g, "") : [cells.shift(), cells.shift()].filter(Boolean).join("/");
    const [cost = "", from = "", ...rest] = cells;
    const price = cost.replace(/[,\s원]/g, "");
    if (!known.has(id)) errors.push(`${index + 1}행 · 판매 자료에 없는 번호 ${id}`);
    else if (!/^\d{1,12}$/.test(price) || rest.some(Boolean)) errors.push(`${index + 1}행 · 원가를 확인하세요`);
    else if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) errors.push(`${index + 1}행 · 적용일은 2026-12-01처럼 넣으세요`);
    else rows.push({ id, price: Number(price), from: from || null });
  }
  return { rows, errors };
}
