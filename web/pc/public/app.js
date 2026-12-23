import {channelReport,drawChannels} from "/pc-ledger/channels.mjs";
import {monthTotals as calculateMonth,previousCosts} from "/pc-ledger/math.mjs";
import {combinedDay,naverDay,naverMonth,naverTotals,parseUnitCosts} from "/naver-math.js";

const byId = (id) => document.getElementById(id);
const form = byId("import-form");
const controls = byId("import-controls");
const dateInput = byId("wing-date");
const fileInput = byId("wing-file");
const wingScope = byId("wing-scope");
const confirmDate = byId("confirm-date");
const monthInput = byId("calendar-month");
const previousMonth = byId("previous-month");
const nextMonth = byId("next-month");
const saveButton = byId("save");
const discardButton = byId("discard");
const filesForm = byId("files-form");
const filesInput = byId("files-input");
const filesSource = byId("files-source");
const filesSave = byId("files-save");
const filesDiscard = byId("files-discard");
const enableDownloads = byId("files-enable-downloads");
const inboxRetry = byId("inbox-retry");
const downloadsStop = byId("downloads-stop");
const missingDate = byId("receipt-missing-date");
const expenseMonth = byId("expense-month");
const expenseCategory = byId("expense-category");
const expenseAmount = byId("expense-amount");
const rateFrom = byId("rate-from");
const editor = byId("manual-editor");
const manualDate = byId("manual-date");
const manualBasis = byId("manual-basis");
const manualAmount = byId("manual-amount");
const manualParcel = byId("manual-parcel");
const manualAd = byId("manual-ad");
const writeControls = [controls, byId("files-controls"), byId("expense-controls"), byId("rate-controls")];
const weekdays = ["월", "화", "수", "목", "금", "토", "일"];
const channelLabels = { seller: "판매자배송", growth: "로켓그로스" };
const scopeLabels = { all: "전체 판매방식", seller: "판매자배송만", growth: "로켓그로스만" };
const adLabels = { center: "광고센터 표시액", report: "상품광고 보고서" };
const fileExtensions = { center: ".csv", report: ".xlsx", rates: ".json" };
const itemHeadings = ["상품·옵션", "옵션 ID", "판매방식", "등급", "순판매량", "순매출", "취소 수량", "취소 금액"];
const calendarLabels = ["순판매량", "순매출", "판매 마진", "광고비", "광고 차감 마진"];
const numbers = new Intl.NumberFormat("ko-KR");
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

let state;
let visibleMonth = "";
let selectedDate = "";
let pendingPreview;
let preview;
let pendingFilePreview;
let filePreview;
let saving = false;
let adMode = "center";
let orderMode = false;
let dateEdited = false;

function element(tag, value, className) {
  const item = document.createElement(tag);
  if (value !== undefined) item.textContent = value;
  if (className) item.className = className;
  return item;
}

function number(value, unit = "") {
  return Number.isFinite(value) ? `${numbers.format(value)}${unit}` : "—";
}

function signed(value, unit = "") {
  return `${value > 0 ? "+" : ""}${number(value, unit)}`;
}

function markSign(element, value) {
  element.classList.toggle("positive", value > 0);
  element.classList.toggle("negative", value < 0);
}

function sum(records, field) {
  if (!records.length || records.some((record) => !Number.isFinite(record[field]))) return null;
  return records.reduce((total, record) => total + record[field], 0);
}

function ledgerDays() {
  return state.ledger ?? state.days;
}

function displayDays() {
  if (!orderMode) return ledgerDays();
  return ledgerDays().filter(d => d.order).map(d => ({
    ...d.order, center: d.center, report: d.report, archiveAd: d.archiveAd, manualAd: d.manualAd,
    source: d.order.api ? "쿠팡 주문 API 기준 잠정" + (d.order.partial ? " · 아직 다 모이지 않은 날" : "") +
      (d.order.growthOrders ? " · 로켓그로스 취소는 빠지지 않은 금액" : "") : d.order.partial ? "주문 기준 잠정 · 일부 판매방식만 수집" : "주문 기준 잠정",
  }));
}

function renderNavigation(year) {
  renderEditBar(year);
  const months = byId("months");
  months.replaceChildren();
  for (let i = 1; i <= 12; i++) {
    const month = year + "-" + String(i).padStart(2, "0");
    const days = ledgerDays().filter(d => d.date.startsWith(month));
    const button = element("button", i + "월");
    button.type = "button";
    button.setAttribute("aria-pressed", String(month === visibleMonth));
    button.append(element("small", days.length ? "판매 " + days.filter(hasSale).length + "일" : "자료 없음"));
    button.addEventListener("click", () => {
      selectMonth(month);
      byId("month-title").scrollIntoView({block:"nearest"});
    });
    months.append(button);
  }
}

function rateLabel(rate) {
  const original = signed(rate.unitMargin, "원");
  return rate.sellerUnitMargin != null && rate.sellerUnitMargin !== rate.unitMargin
    ? original + " / 판매자배송 " + signed(rate.sellerUnitMargin, "원") : original;
}

function renderOptions(days) {
  const rates = (state.rates ?? []).filter(r => r.from.slice(0,7) <= visibleMonth)
    .sort((a,b) => a.from.localeCompare(b.from));
  const index = new Map(rates.map(r => [r.id, {rate:r, items:[]}]));
  const missing = new Set();
  for (const day of days) {
    for (const item of day.items) {
      const id = item.vendorItemId;
      if (!index.has(id)) index.set(id,{rate:{id,name:item.name},items:[]});
      index.get(id).items.push(item);
      if (item.quantity && !Number.isFinite(item.unitMargin)) missing.add(id);
    }
  }
  const label = visibleMonth + (orderMode ? " 주문 잠정" : " WING");
  byId("option-title").textContent = label + " · 옵션별 마진 " + index.size + "개 · 미지정 " + missing.size + "개";
  const unknown = days.filter(d => hasSale(d) && d.amount && !d.items.length).map(d => Number(d.date.slice(-2))+"일");
  byId("option-info").textContent = "개당 마진은 해당 월의 마지막 적용값입니다. 판매 마진은 판매일 기준이며 광고비 차감 전입니다. " +
    (missing.size ? "미지정 옵션 " + [...missing].join(", ") + ". " : "") +
    (unknown.length ? "상품별 내역이 없는 " + unknown.join(", ") + "은 옵션 합계에서 제외합니다." : "판매 내역이 없는 옵션은 — 로 표시합니다.");
  if (days.some(d => d.manualMargin)) byId("option-info").textContent += " 직접 입력한 하루 총마진은 옵션별로 나누지 않습니다.";
  const rows = [...index.values()].map(({rate,items}) => {
    const edit = actionButton("수정", () => {
      if (saving || !canReplaceForm("rate")) return;
      byId("ledger-inputs").open = true;
      fillRate({...rate, from: rate.from && rate.from.startsWith(visibleMonth) ? rate.from : visibleMonth + "-01"});
    });
    edit.setAttribute("aria-label",rate.id+" 개당 마진 수정");
    return [rate.id, rate.name, rate.grade || "—", rateLabel(rate), edit,
      number(sum(items,"quantity"),"개"),number(sum(items,"amount"),"원"), signed(sum(items,"margin"),"원")];
  });
  byId("option-rows").replaceChildren(table(["옵션 ID","상품명","등급","개당 마진","수정","판매량","매출","판매 마진"],rows));
}

function hasSale(day) {
  return Number.isFinite(day.quantity) || Number.isFinite(day.amount) || Boolean(day.items?.length);
}

function dayAd(day) {
  if (Number.isFinite(day.manualAd)) return { value: day.manualAd, source: "manual" };
  if (adMode === "report" && Number.isFinite(day.report)) return { value: day.report, source: "report" };
  if (Number.isFinite(day.center)) return { value: day.center, source: "center" };
  if (Number.isFinite(day.report)) return { value: day.report, source: "report" };
  if (Number.isFinite(day.archiveAd)) return { value: day.archiveAd, source: "archive" };
  return { value: null, source: "" };
}

function ledgerTotals(days) {
  const sales = days.filter(hasSale);
  const marginDays = days.filter(d => hasSale(d) || d.manualMargin);
  const knownAds = days.map(dayAd).filter(({ source }) => source);
  const ad = sum(knownAds, "value");
  const missingAd = marginDays.filter((day) => !dayAd(day).source).length;
  const missingMargin = sales.filter((day) => !Number.isFinite(day.margin)).length;
  const adOnly = days.filter((day) => !hasSale(day) && !day.manualMargin && dayAd(day).source).length;
  const margin = sum(marginDays, "margin");
  return {
    quantity: sum(sales, "quantity"), amount: sum(sales, "amount"), margin, ad,
    net: Number.isFinite(margin) && !missingAd && !adOnly ? margin - ad : null,
    salesCount: sales.length, adCount: knownAds.length, adOnly,
    missingAd, missingMargin,
  };
}

function dayWarnings(day) {
  return Array.isArray(day?.warning) ? day.warning : (day?.warning ? [day.warning] : []);
}

function monthExpenses(month) {
  const entries = (state.expenses ?? []).filter((entry) => entry.month === month);
  return { cost: sum(entries, "amount"), delivery: entries.find(e => e.category === "택배비")?.amount };
}

function afterExpenses(totals, cost) {
  return Number.isFinite(totals.net) && Number.isFinite(cost) ? totals.net - cost : null;
}

function monthlyTotals(month, days, orders = false) {
  const totals = ledgerTotals(days);
  const confirmed = state.confirmedAds?.[month];
  const end = calendarDate(month + "-01");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  if (orders || !Number.isFinite(confirmed) || totals.salesCount !== end.getUTCDate() || totals.adOnly) return totals;
  return {...totals, confirmed: true, ad: confirmed, net: totals.margin == null ? null : totals.margin - confirmed};
}

function calendarDate(date) {
  return new Date(`${date}T00:00:00Z`);
}

function previousDate(date) {
  const day = calendarDate(date);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

function dateText(date) {
  const [year, month, day] = date.split("-").map(Number);
  return `${year}년 ${month}월 ${day}일`;
}

function setMessage(id, message = "") {
  const output = byId(id);
  output.textContent = message;
  output.hidden = !message;
}

async function request(path, options, fallback) {
  const response = await fetch(path, { cache: "no-store", ...options });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new Error(typeof body?.error === "string" ? body.error : fallback);
  }
  return body;
}

function displayError(error, fallback) {
  setMessage("import-error", error instanceof TypeError ? fallback : error.message);
}

function table(headings, rows) {
  const result = element("table");
  const headingRow = result.createTHead().insertRow();
  for (const heading of headings) {
    const cell = element("th", heading);
    cell.scope = "col";
    headingRow.append(cell);
  }
  const body = result.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
    }
  }
  return result;
}

function valueSpan(value, unit, className = "", sign = false) {
  const item = element("span", sign ? signed(value, unit) : number(value, unit), className);
  if (!Number.isFinite(value)) item.classList.add("unavailable");
  if (sign || value < 0) markSign(item, value);
  return item;
}

function appendCalendarValues(target, totals) {
  const margin = valueSpan(totals.margin, "", "", true);
  const ad = valueSpan(totals.ad, "");
  const net = valueSpan(totals.net, "", "net", true);
  if (totals.missingMargin) margin.textContent = "마진 대기";
  if (totals.missingAd && totals.adCount === 0) ad.textContent = "광고 대기";
  if (!Number.isFinite(totals.net) && (totals.salesCount || totals.adCount)) net.textContent = "미확정";
  target.append(
    valueSpan(totals.quantity, "개"), valueSpan(totals.amount, "", "amount"),
    margin, ad, net,
  );
}

function selectMonth(month) {
  if (!monthPattern.test(month) || month.startsWith("0000")) {
    monthInput.value = visibleMonth;
    return;
  }
  if (selectedDate) syncDayLink("");
  visibleMonth = month;
  orderMode = false;
  selectedDate = "";
  const keepExpenseInput = dirtySettings.has("expense");
  if (!keepExpenseInput) expenseMonth.value = month;
  renderCalendar();
  renderDetail();
  renderExpenses(keepExpenseInput);
}

function shiftMonth(offset) {
  const date = calendarDate(`${visibleMonth}-01`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  selectMonth(date.toISOString().slice(0, 7));
}

function renderCalendar() {
  const firstDay = calendarDate(`${visibleMonth}-01`);
  const monthEnd = new Date(firstDay);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const daysInMonth = monthEnd.getUTCDate();
  const startingColumn = (firstDay.getUTCDay() + 6) % 7;
  const originals = ledgerDays().filter(day => day.date.startsWith(visibleMonth));
  const orders = originals.filter(day => day.order);
  byId("order-tools").hidden = !orders.length;
  if (!orders.length) orderMode = false;
  byId("order-view").setAttribute("aria-pressed",String(orderMode));
  byId("wing-view").setAttribute("aria-pressed",String(!orderMode));
  byId("amount-label").textContent = orderMode ? "주문액 (잠정)" : "WING 순매출";
  const monthDays = displayDays().filter((day) => day.date.startsWith(visibleMonth));
  const orderTotals = ledgerTotals(orders.map(d => ({...d.order,center:d.center,report:d.report,archiveAd:d.archiveAd,manualAd:d.manualAd})));
  byId("order-info").textContent = "WING " + originals.filter(hasSale).length + "일 · 주문 " + orders.length +
    "일 " + number(orderTotals.amount,"원") + " · 잠정 판매 마진 " + signed(orderTotals.margin,"원") +
    " · 두 기준은 합산하지 않습니다. 주문은 일부 판매방식이나 취소·반품이 빠질 수 있습니다.";
  const paired = orders.filter(d => dayAd(d).source && Number.isFinite(d.order.margin));
  if (paired.length) {
    const net = paired.reduce((s,d) => s + d.order.margin - dayAd(d).value, 0);
    byId("order-info").textContent += " 광고비 확인 " + paired.length + "일의 잠정 광고 차감 마진 " + signed(net,"원");
  }
  renderNavigation(visibleMonth.slice(0,4));
  renderOptions(monthDays);
  const dayIndex = new Map(monthDays.map((day) => [day.date, day]));
  const [year, month] = visibleMonth.split("-").map(Number);
  byId("month-title").textContent = `${year}년 ${month}월 일별 마진` + (orderMode ? " · 주문 잠정" : "");
  renderMonthSummary(monthDays, daysInMonth);
  if(!state.demo)renderChannels();
  renderYear();
  monthInput.value = visibleMonth;
  previousMonth.disabled = visibleMonth === "0001-01";
  nextMonth.disabled = visibleMonth === "9999-12";

  const heading = element("div", undefined, "week-head");
  const dayClasses = ["", "", "", "", "", "saturday", "sunday"];
  heading.append(element("span", "항목"));
  weekdays.forEach((day, index) => heading.append(element("span", day, dayClasses[index])));
  heading.append(element("span", "주간 합계"));
  const calendar = byId("calendar");
  calendar.replaceChildren(heading);
  for (let start = 1 - startingColumn; start <= daysInMonth; start += 7) {
    const week = element("div", undefined, "week");
    const rowKey = element("div", undefined, "row-key");
    rowKey.append(element("span", "날짜", "day-number"));
    calendarLabels.forEach((label, index) => rowKey.append(element("span", orderMode && index < 2 ? ["주문 수량","주문액"][index] : label, index === calendarLabels.length - 1 ? "net" : "")));
    week.append(rowKey);
    const weekDays = [];
    let daysInWeek = 0;
    for (let column = 0; column < weekdays.length; column += 1) {
      const dayNumber = start + column;
      if (dayNumber < 1 || dayNumber > daysInMonth) {
        const blank = element("div", undefined, "blank-day");
        blank.setAttribute("aria-hidden", "true");
        week.append(blank);
        continue;
      }
      daysInWeek += 1;
      const date = `${visibleMonth}-${String(dayNumber).padStart(2, "0")}`;
      const day = dayIndex.get(date);
      if (day) weekDays.push(day);
      const button = element("button", undefined, `day ${dayClasses[column]}`);
      button.type = "button";
      button.dataset.date = date;
      button.setAttribute("aria-controls", "day-detail");
      button.setAttribute("aria-expanded", String(date === selectedDate));
      const totals = ledgerTotals(day ? [day] : []);
      const warnings = dayWarnings(day);
      if (day?.items?.length) {
        button.title = day.items.filter(item => item.quantity !== 0 || item.amount !== 0)
          .map(item => [item.name || item.productName || item.vendorItemId, item.grade,
            channelLabels[item.channel], number(item.quantity, "개")].filter(Boolean).join(" · ")).join("\n");
      }
      const dayLabel = day
        ? `순판매량 ${number(totals.quantity, "개")}, 순매출 ${number(totals.amount, "원")}, 판매 마진 ${signed(totals.margin, "원")}, 광고비 ${number(totals.ad, "원")}, 광고 차감 마진 ${signed(totals.net, "원")}`
        : "등록된 자료 없음";
      button.setAttribute("aria-label", `${dateText(date)} ${weekdays[column]}요일, ${dayLabel}${warnings.length ? `, ${warnings.join(" · ")}` : ""}`);
      const numberLabel = element("span", dayNumber, "day-number");
      if (day?.manualMargin || day?.manualAd != null) {
        numberLabel.append(element("span", " 수기", "manual-mark"));
        button.setAttribute("aria-label",button.getAttribute("aria-label") + ", 직접 입력 포함");
      }
      if (warnings.length) {
        const mark = element("span", " ●", "warning-mark");
        mark.setAttribute("aria-hidden", "true");
        mark.title = warnings.join(" · ");
        numberLabel.append(mark);
      }
      button.append(numberLabel);
      appendCalendarValues(button, totals);
      if (!orderMode && day?.order?.api && !hasSale(day)) {
        // 합계에는 넣지 않는 주문 기준 금액. 칸에만 보여 준다.
        const [, quantity, amount] = button.children;
        quantity.textContent = number(day.order.quantity, "개");
        amount.textContent = "잠정 " + number(day.order.amount);
        for (const cell of [quantity, amount]) { cell.className = "tentative"; }
        button.setAttribute("aria-label", `${dateText(date)} ${weekdays[column]}요일, 판매 자료 없음, 주문 기준 잠정 ${number(day.order.quantity, "개")} ${number(day.order.amount, "원")}`);
      }
      week.append(button);
    }
    const total = element("div", undefined, "week-total");
    const totals = ledgerTotals(weekDays);
    const weekNumber = Math.floor((start + startingColumn - 1) / 7) + 1;
    const weekLabel = element("span", `${weekNumber}주차 · ${orderMode ? "주문" : "판매"} ${totals.salesCount}/${daysInWeek} · 광고 ${totals.adCount}`, "day-number");
    weekLabel.title = `판매 ${totals.salesCount}/${daysInWeek}일 · 광고 ${totals.adCount}일 · 광고만 ${totals.adOnly}일 · 지정 마진 대기 ${totals.missingMargin}일 · 판매일 광고 대기 ${totals.missingAd}일`;
    weekLabel.setAttribute("aria-label", weekLabel.title);
    total.append(weekLabel);
    appendCalendarValues(total, totals);
    week.append(total);
    calendar.append(week);
  }
  renderNaverCalendar();
}

function estimateMonth(month,days) {
  const costs=state.expenses ?? [];
  return calculateMonth(month,days.map(d=>({...d,ad:dayAd(d).value})),
    costs.filter(e=>e.month===month),state.today,previousCosts(month,costs),state.confirmedAds?.[month]);
}

function renderMonthSummary(days, daysInMonth) {
  const totals = monthlyTotals(visibleMonth, days, orderMode);
  const { cost, delivery } = monthExpenses(visibleMonth);
  const estimate = estimateMonth(visibleMonth, days);
  const final = orderMode ? afterExpenses(totals, cost) : estimate.estimate;
  byId("month-final-label").textContent = orderMode ? "주문 잠정 마진" : "월 예상 마진";
  const alert = byId("month-missing");
  alert.hidden = orderMode || !estimate.warnings.length;
  alert.replaceChildren(element("strong","누락 확인 · 입력된 마진과 비용만 반영했습니다."),
    ...estimate.warnings.map(w=>element("div",w)));
  byId("month-amount").textContent = number(totals.amount, "원");
  byId("month-ad").textContent = number(totals.ad, "원");
  // Show the available subtotal only here, never use it to finalize net profit.
  const priced = days.filter(d => (hasSale(d) || d.manualMargin) && Number.isFinite(d.margin));
  const partial = totals.missingMargin > 0 && priced.length > 0;
  byId("month-margin-label").textContent = partial
    ? `판매 마진 · 일부 (${priced.length}/${priced.length + totals.missingMargin}일)` : "판매 마진";
  const displayMargin = partial ? sum(priced, "margin") : totals.margin;
  for (const [id, value] of [["month-margin", displayMargin], ["month-net", totals.net], ["month-final", final]]) {
    const target = byId(id);
    target.textContent = signed(value, "원");
    markSign(target, value);
  }
  const coverage = [
    `순판매량 ${number(totals.quantity, "개")}`, `광고비 ${number(totals.ad, "원")}`,
    Number.isFinite(cost) ? `월 비용 ${number(cost, "원")}` : "월 비용 미등록",
    `판매 ${totals.salesCount}/${daysInMonth}일 · 광고 ${totals.adCount}/${daysInMonth}일`,
  ];
  if (totals.adOnly) coverage.push(`광고만 등록된 ${totals.adOnly}일의 판매 자료가 필요해 차감 마진은 미확정입니다.`);
  else if (totals.salesCount && totals.salesCount < daysInMonth) coverage.push("등록된 날짜만 집계");
  const warnings = days.filter(day => dayWarnings(day).length);
  if (warnings.length) coverage.push("● " + warnings.map(day => Number(day.date.slice(-2)) + "일").join("·") + " 수량 확인 필요");
  if (delivery != null) coverage.push("월 택배비 " + number(delivery, "원"));
  else if (days.some(d => d.items?.some(i => i.channel === "seller" && i.quantity))) {
    coverage.push("월 택배비 미입력 · 비용 차감 후 금액은 잠정입니다");
  }
  if (totals.missingMargin) coverage.push("마진 대기 " + days.filter(d => hasSale(d) && !Number.isFinite(d.margin)).map(d => Number(d.date.slice(-2)) + "일").join(", "));
  if (totals.confirmed) coverage.push("월 광고비 확정 · 일별 누락 금액은 배분하지 않습니다.");
  else if (totals.missingAd) coverage.push(`판매일 광고 대기 ${totals.missingAd}일`);
  if (days.some(d => d.archived)) coverage.push("WING 보관 자료 포함 · 새로 등록한 판매일 우선");
  if (days.some(d => dayAd(d).source === "archive")) coverage.push("과거 엑셀의 일별 광고비 사용 · 세금과 누락일 때문에 엑셀 월 합계와 다를 수 있습니다.");
  byId("month-coverage").textContent = coverage.join("  ·  ");
  const edited = days.filter(d => d.manualMargin || d.manualAd != null);
  const marginOnly = days.filter(d => d.manualMargin && !hasSale(d)).length;
  byId("manual-summary").textContent = edited.length ? "직접 입력 " +
    edited.map(d => Number(d.date.slice(-2)) + "일").join(", ") +
    (marginOnly ? " · 판매 자료 없이 마진만 입력한 " + marginOnly + "일은 매출과 수량에서 제외했습니다." : "") : "";
}

function renderYear() {
  if (!state || !visibleMonth) return;
  const year = visibleMonth.slice(0, 4);
  byId("year-title").textContent = `${Number(year)}년 월별 내역`;
  if (!byId("year-history").open) return;
  const yearDays = ledgerDays().filter((day) => day.date.startsWith(`${year}-`));
  const expenses = (state.expenses ?? []).filter((entry) => entry.month.startsWith(`${year}-`));
  const missingCosts = [];
  const periods = [], estimates = [];
  const historyRow = (label, totals, cost, result) => [
    label, `${totals.salesCount}일`, `${totals.adCount}일`, `${totals.adOnly}일`, number(totals.quantity, "개"), number(totals.amount, "원"),
    signed(totals.margin, "원"), number(totals.ad, "원"), signed(totals.net, "원"), number(cost, "원"),
    signed(result, "원"),
  ];
  const rows = Array.from({ length: 12 }, (_, index) => {
    const month = `${year}-${String(index + 1).padStart(2, "0")}`;
    const days = yearDays.filter((day) => day.date.startsWith(month));
    const { cost } = monthExpenses(month);
    if (days.length && !Number.isFinite(cost)) missingCosts.push(`${index + 1}월`);
    const button = element("button", `${index + 1}월 열기`, "compact");
    button.type = "button";
    button.addEventListener("click", () => {
      selectMonth(month);
      monthInput.focus();
    });
    const totals = monthlyTotals(month, days);
    if (days.length) periods.push(totals);
    if (totals.confirmed) button.textContent += " · 광고비 확정";
    const estimate=estimateMonth(month,days);
    if(estimate.estimate!=null) estimates.push(estimate);
    if(estimate.warnings.length) button.title=estimate.warnings.join(" · ");
    return historyRow(button, totals, cost, estimate.estimate);
  });
  const totals = ledgerTotals(yearDays);
  if (periods.some(period => period.confirmed)) {
    totals.ad = sum(periods.filter(period => period.ad != null), "ad");
    totals.net = sum(periods.filter(period => period.salesCount || period.adOnly || period.margin != null), "net");
  }
  rows.push(historyRow("연간 합계", totals, sum(expenses, "amount"), sum(estimates,"estimate")));
  const coverage = ["WING 기준 · 직접 입력 포함 · 주문 잠정 제외 · 연간 예상은 계산 가능한 월만 합산"];
  if (totals.adOnly) coverage.push(`광고만 등록 ${totals.adOnly}일 · 차감 마진 미확정`);
  if (missingCosts.length) coverage.push(`비용 미등록 ${missingCosts.join(", ")}`);
  if (totals.missingMargin) coverage.push(`마진 대기 ${totals.missingMargin}일`);
  if (totals.missingMargin) coverage.push(yearDays.filter(d => hasSale(d) && !Number.isFinite(d.margin)).map(d => d.date.slice(5).replace("-","/")).join(", "));
  if (yearDays.some(d => dayAd(d).source === "archive")) coverage.push("기존 엑셀 일별 광고비 포함");
  if (expenses.some(e => e.category === "택배비")) coverage.push("입력한 택배비는 월 비용에 포함됩니다.");
  if (totals.missingAd) coverage.push(`일별 광고비 미입력 ${totals.missingAd}일`);
  if (totals.missingAd) coverage.push(yearDays.filter(d => (hasSale(d) || d.manualMargin) && !dayAd(d).source).map(d => d.date.slice(5).replace("-","/")).join(", "));
  byId("year-coverage").textContent = coverage.join(" · ");
  const headings = ["월", "판매 등록일", "광고 등록일", "광고만 등록", "순판매량", "순매출", "판매 마진", "광고비", "광고 차감 마진", "등록 비용", "월 예상 마진"];
  byId("year-months").replaceChildren(table(headings, rows));
  const original = Object.entries(state.workbook ?? {}).filter(([month]) => month.startsWith(year+"-"));
  const old = byId("old-months");
  old.replaceChildren();
  if (original.length) {
    old.append(element("h3","기존 엑셀 월 합계 · 비교용"),element("p","위 표는 WING과 일별 광고비 기준입니다. 아래 원본 금액은 따로 보관하며 더하지 않습니다.","muted"),
      table(["월","매출","마진","광고비","고정비","총 마진"],original.map(([month,v]) =>
        [Number(month.slice(-2))+"월", ...[v.amount,v.margin,v.ad,v.cost,v.net].map(n => number(Math.round(n),"원"))])));
  }
}

function syncDayLink(date) {
  const hash = date ? (orderMode ? "#order=" : "#day=") + date : "";
  if (location.hash !== hash) history.replaceState(null, "", location.pathname + location.search + hash);
}

function selectDay(date) {
  selectedDate = date;
  syncDayLink(date);
  for (const button of byId("calendar").querySelectorAll("button.day")) {
    button.setAttribute("aria-expanded", String(button.dataset.date === selectedDate));
  }
  renderDetail();
}

function showDay(date, orders = orderMode) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000") ||
      !Number.isFinite(Date.parse(date)) || calendarDate(date).toISOString().slice(0,10) !== date) return;
  const month = date.slice(0,7);
  if (visibleMonth !== month) selectMonth(month);
  if (orders !== orderMode) {
    orderMode = orders;
    renderCalendar();
  }
  selectDay(date);
  byId("day-detail").scrollIntoView({block:"start"});
}

function activeItems(day) {
  return (day?.items ?? []).filter(i => i.quantity !== 0 || i.amount !== 0 || i.cancelQuantity || i.cancelAmount);
}

function renderProducts(day, totals) {
  const target = byId("day-products");
  target.replaceChildren();
  const rows = activeItems(day).sort((a,b) => b.amount - a.amount).map(item => {
    const product = element("div", item.name || item.productName || item.vendorItemId);
    const sub = [channelLabels[item.channel], item.grade === "새상품" ? "" : item.grade].filter(Boolean);
    if (sub.length) product.append(element("small", sub.join(" · ")));
    const margin = element("span", number(item.margin, "원"));
    markSign(margin, item.margin);
    return [product, number(item.quantity, "개"), number(item.amount,"원"), margin];
  });
  if (!day || (!hasSale(day) && !day.manualMargin)) return;
  if (!rows.length) {
    const message = day.quantity === 0 && day.amount === 0 ? "판매 합계 0개 · 상품별 내역 없음"
      : "상품별 내역이 없어 하루 합계만 표시합니다.";
    target.append(element("p", message, "muted"));
  }
  const headings = orderMode ? ["상품", "주문 수량", "주문액", "잠정 마진"] : ["상품", "판매수량", "매출", "판매 마진"];
  const list = table(headings, rows);
  const foot = list.createTFoot().insertRow();
  const caption = element("th", day.manualMargin ? "합계 · 수기 마진" : "합계");
  caption.scope = "row";
  foot.append(caption);
  for (const value of [number(totals.quantity,"개"), number(totals.amount,"원"),
    Number.isFinite(totals.margin) ? number(totals.margin, "원") : "마진 대기"]) foot.insertCell().textContent = value;
  markSign(foot.lastElementChild, totals.margin);
  target.append(list);
}

function itemName(item) {
  const label = element("span", item.name || item.productName || item.vendorItemId);
  if (item.productName && item.name && item.productName !== item.name) {
    label.append(element("small", item.productName));
  }
  return label;
}

function itemRows(items) {
  return items.map((item) => [
    itemName(item), item.vendorItemId, channelLabels[item.channel] || "—", item.grade || "—",
    number(item.quantity, "개"), number(item.amount, "원"),
    Number.isFinite(item.cancelQuantity) ? number(item.cancelQuantity, "개") : "미제공",
    Number.isFinite(item.cancelAmount) ? number(item.cancelAmount, "원") : "미제공",
  ]);
}

function renderDetail() {
  const section = byId("day-detail");
  section.hidden = !selectedDate;
  if (!selectedDate) return;
  const days = displayDays();
  const day = days.find((entry) => entry.date === selectedDate);
  byId("detail-date").value = selectedDate;
  byId("day-prev").disabled = selectedDate === "0001-01-01";
  byId("day-next").disabled = selectedDate === "9999-12-31";
  const next = days.find(d => d.date > selectedDate && activeItems(d).length);
  const jump = byId("day-with-items");
  jump.hidden = !next || activeItems(day).length > 0;
  jump.dataset.date = next?.date ?? "";
  if (next) jump.textContent = dateText(next.date) + " 상품 보기";
  const basis = byId("detail-basis");
  basis.hidden = !orderMode && !ledgerDays().some(d => d.date === selectedDate && d.order);
  basis.textContent = orderMode ? "WING 판매 보기" : "잠정 주문 보기";
  const totals = ledgerTotals(day ? [day] : []);
  renderProducts(day, totals);
  const ad = day ? dayAd(day) : { value: null, source: "" };
  byId("day-edit").disabled = selectedDate > state.today || (orderMode && !day);
  byId("day-edited").textContent = day?.manualMargin
    ? "직접 입력한 총마진 적용 중 · 자동 계산 " + signed(day.automaticMargin,"원") + " · 옵션 내역은 원래 계산값을 보여 줍니다." : "";
  byId("detail-title").textContent = dateText(selectedDate) + (orderMode ? " 상품별 주문 · 잠정" : " 상품별 판매");
  byId("detail-total").textContent = day && (hasSale(day) || day.manualMargin)
    ? "광고 차감 마진 " + (Number.isFinite(totals.net) ? signed(totals.net,"원") : "미확정")
    : orderMode ? "등록된 주문이 없습니다." : "아직 WING 판매 자료가 없습니다.";
  byId("detail-data-source").textContent = day?.source ? `판매 자료 출처 ${day.source}` : "";
  byId("detail-ad").textContent = ad.source
    ? `광고비 ${number(ad.value, "원")} · ${ad.source === "manual" ? "직접 입력" : adLabels[ad.source] ?? "기존 엑셀 일별 광고비"}${ad.source !== adMode ? " 사용" : ""}`
    : day ? "광고비 자료를 기다리는 중입니다." : "";
  const target = byId("detail-items");
  byId("day-options").hidden = !day?.items.length;
  target.replaceChildren();
  const warnings = [...dayWarnings(day)];
  if (day?.conflict) warnings.push("새로 받은 금액이 저장된 금액과 다릅니다. 위쪽 금액 대조에서 확인하세요.");
  if (day?.early) warnings.push("새벽에 받은 잠정 금액입니다. 다시 확인하기 전에는 확정하지 않습니다.");
  if (day?.oneChannel) warnings.push(({seller:"판매자배송",growth:"로켓그로스"}[day.oneChannel] ?? "한 가지 판매방식") + " 자료만 등록된 날입니다. 다른 판매방식이 빠지지 않았는지 확인하세요.");
  if (day?.workbookMargin) warnings.push("WING 매출과 일치하는 엑셀 마진을 표시합니다.");
  if (day?.items.length) {
    const rows = day.items.map(item => {
      const name = element("strong", item.name || item.productName || item.vendorItemId);
      const product = element("div");
      product.append(name, element("small", [channelLabels[item.channel], item.grade,
        "옵션 " + item.vendorItemId].filter(Boolean).join(" · ")));
      if (item.productName && item.productName !== item.name) name.title = item.productName;
      if (Number.isFinite(item.cancelQuantity) || Number.isFinite(item.cancelAmount)) {
        product.append(element("small", "취소 수량 " + number(item.cancelQuantity, "개") +
          " · 취소 금액 " + number(item.cancelAmount, "원")));
      }
      const margin = element("strong", signed(item.margin, "원"));
      markSign(margin, item.margin);
      return [product, element("strong", number(item.quantity, "개")), number(item.amount, "원"),
        signed(item.unitMargin, "원"), margin, rateButton(item)];
    });
    const headings = orderMode ? ["주문 수량", "주문액"] : ["순판매량", "순매출"];
    target.append(table(["상품·옵션", ...headings, "개당 마진", "판매 마진", "수정"], rows));
    if (day.items.some(i => !Number.isFinite(i.cancelQuantity) || !Number.isFinite(i.cancelAmount))) {
      warnings.push("별도 취소 내역이 없는 상품은 취소 수량과 금액을 표시하지 않습니다.");
    }
    const missing = day.items.filter((item) => !Number.isFinite(item.unitMargin) && item.quantity !== 0);
    if (missing.length) {
      warnings.push(`지정 마진이 없는 옵션 내역 ${missing.length}줄 · 마진 미계산 순판매량 ${number(sum(missing, "quantity"), "개")}`);
    }
  }
  setMessage("detail-warning", warnings.join(" · "));
  const rawDay = orderMode ? null : state.days.find((entry) => entry.date === selectedDate);
  byId("detail-source").hidden = !rawDay?.items.length;
  const raw = byId("detail-source-items");
  raw.replaceChildren();
  if (rawDay?.items.length) raw.append(table(itemHeadings, itemRows(rawDay.items)));
}

function rateButton(item) {
  const button = element("button", Number.isFinite(item.unitMargin) ? "수정" : "마진 입력", "compact");
  button.type = "button";
  button.setAttribute("aria-label", `${item.vendorItemId} 지정 마진 입력`);
  button.addEventListener("click", () => {
    if (saving || !canReplaceForm("rate")) return;
    byId("ledger-inputs").open = true;
    const matching = (state.rates ?? [])
      .filter((rate) => String(rate.id) === String(item.vendorItemId) && rate.from <= selectedDate)
      .sort((a, b) => b.from.localeCompare(a.from))[0];
    fillRate({
      id: item.vendorItemId,
      from: selectedDate,
      name: matching?.name || item.name || item.productName || item.vendorItemId,
      grade: matching?.grade || item.grade || "",
      unitMargin: matching?.unitMargin ?? item.unitMargin,
      parcel: matching?.parcel ?? 0,
    });
  });
  return button;
}

function changeAdMode(mode) {
  if (!state) return;
  adMode = mode;
  for (const name of Object.keys(adLabels)) {
    byId(`ad-${name}`).setAttribute("aria-pressed", String(name === adMode));
  }
  byId("ad-explanation").textContent = mode === "center"
    ? "광고센터 자료가 없으면 상품광고 보고서를 씁니다."
    : "상품광고 보고서가 없으면 광고센터 자료를 씁니다.";
  renderCalendar();
  renderDetail();
  renderReceipt();
}

function clearPreview() {
  if (pendingPreview) setMessage("import-status");
  pendingPreview?.abort();
  pendingPreview = undefined;
  preview = undefined;
  byId("preview").hidden = true;
}

function clearFilePreview() {
  if (pendingFilePreview) setMessage("files-status");
  pendingFilePreview?.abort();
  pendingFilePreview = undefined;
  filePreview = undefined;
  enableDownloads.checked = false;
  byId("files-downloads").hidden = true;
  byId("files-preview").hidden = true;
}

function wantsDownloadImports() {
  return !!filePreview?.eligibleDownloads && !byId("files-downloads").hidden && enableDownloads.checked;
}

function updateFilesSave() {
  filesSave.disabled = saving || !filePreview || (filePreview.unchanged && !wantsDownloadImports());
}

function lockWrites(locked) {
  saving = locked;
  for (const group of writeControls) group.disabled = locked;
  saveButton.disabled = locked || !preview || preview.unchanged;
  discardButton.disabled = locked;
  updateFilesSave();
  filesDiscard.disabled = locked;
  enableDownloads.disabled = locked;
  inboxRetry.disabled = locked;
  downloadsStop.disabled = locked;
  for (const id of ["edit-daily","edit-options","edit-parcel","edit-expenses","manual-controls"]) byId(id).disabled = locked;
}

function refreshLedger(newState) {
  applyStateNotices(newState);
  renderCalendar();
  renderDetail();
  renderExpenses(dirtySettings.has("expense"));
  renderRates();
}

function applyStateNotices(newState) {
  const oldDate = state?.today;
  state = newState;
  dateInput.max = state.today;
  if (oldDate !== state.today && !dateEdited && !fileInput.files.length && !confirmDate.checked) {
    dateInput.value = previousDate(state.today);
  }
  renderStateNotices();
  setMessage("receipt-refresh-error");
}

function renderReceipt() {
  const receipt = !state.demo && state.receipt;
  byId("receipt").hidden = !receipt;
  if (!receipt) return;

  byId("receipt-title").textContent = `어제 광고비 · ${dateText(receipt.date)}`;
  const ad = dayAd(ledgerDays().find(d => d.date === receipt.date) ?? receipt);
  let status;
  if (ad.source) status = number(ad.value, "원") + " · " + (adLabels[ad.source] ?? (ad.source === "manual" ? "직접 입력" : "기존 엑셀")) + " 반영";
  else if (!receipt.afterEight) status = "아직 반영된 광고비가 없습니다. 보고서를 예약했다면 오전 8시 이후 쿠팡에서 확인해 주세요.";
  else status = "아직 반영된 광고비가 없습니다. 쿠팡에서 전날 보고서를 내려받아 주세요.";
  byId("receipt-status").textContent = status;
  byId("receipt-latest").textContent = [
    `광고센터 최근 자료 ${receipt.latestCenter ? dateText(receipt.latestCenter) : "없음"}`,
    `보고서 최근 자료 ${receipt.latestReport ? dateText(receipt.latestReport) : "없음"}`,
  ].join(" · ");
  byId("receipt-import").hidden = !!ad.source || !receipt.afterEight;

  const dates = ledgerDays().filter(d => (hasSale(d) || d.manualMargin) && d.date <= receipt.date && !dayAd(d).source).map(d => d.date);
  byId("receipt-missing").hidden = !dates.length;
  if (Array.from(missingDate.options).slice(1).map((option) => option.value).join() !== dates.join()) {
    const prompt = element("option", "날짜 선택");
    prompt.value = "";
    missingDate.replaceChildren(prompt);
    for (const date of dates) {
      const option = element("option", dateText(date));
      option.value = date;
      missingDate.append(option);
    }
  }
}

function showOnline(info) {
  const panel=byId("online-panel");
  panel.hidden = !info || info.state === "disabled";
  if (panel.hidden) return;
  byId("online-view").hidden = info.state !== "synced";
  const time = info.updatedAt ? new Date(info.updatedAt).toLocaleString("ko-KR", {
    timeZone:"Asia/Seoul",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"
  }) : "";
  byId("online-status").textContent = info.message + (time ? " · 마지막 반영 " + time : "");
  const change=byId("online-overwrite");
  change.hidden=!info.confirm;
  if(change.dataset.confirm!==(info.confirm??"")){
    change.dataset.confirm=info.confirm??"";
    delete change.dataset.armed;
    change.textContent="웹 자료를 이 PC 자료로 바꾸기";
  }
}
byId("online-overwrite").addEventListener("click", async () => {
  const button=byId("online-overwrite");
  if(!button.dataset.armed){
    button.dataset.armed="1";
    button.textContent="웹에만 있던 내용은 사라집니다. 한 번 더 누르면 바꿉니다";
    return;
  }
  button.disabled=true;
  try {
    showOnline(await postJson("/api/online-overwrite", {confirm:button.dataset.confirm}, "온라인 반영을 확인하지 못했습니다."));
  } catch(error) {
    byId("online-status").textContent=error.message;
  } finally { button.disabled=false; }
});
function showGaps(list, orders) {
  const missing = (list ?? []).filter(r => r.reason === "missing");
  const auto = state.yesterday;
  byId("gap-auto").hidden = !auto;
  byId("gap-fetch").disabled = !!auto?.running;
  byId("gap-result").textContent = auto?.pastNote ?? "";
  byId("gaps").hidden = !missing.length;
  byId("gaps-title").textContent = "판매 자료가 빠진 날 " + missing.length + "일";
  byId("gap-list").replaceChildren(table(["판매일", "주문 수량 (잠정)", "주문액 (잠정)", "자동 받기", "등록"], missing.map(r => {
    const actions = element("div");
    actions.className = "edit-actions";
    const register = element("button", "파일 등록");
    register.type = "button"; register.className = "compact";
    register.addEventListener("click", () => registerDay(r.date));
    actions.append(register);
    if (r.order) {
      const view = element("button", "상품 보기");
      view.type = "button"; view.className = "compact";
      view.addEventListener("click", () => showDay(r.date, true));
      actions.append(view);
    }
    const partial = r.order?.partial ? " · 덜 모임" : "";
    return [r.date, r.order ? number(r.order.quantity, "개") : "—", r.order ? number(r.order.amount, "원") + partial : "주문 자료 없음", auto?.past?.[r.date]?.result ?? "—", actions];
  })));
  byId("gap-note").textContent = orders?.error ? "수집기의 주문 합계(pc-orders.json)를 읽지 못했습니다. 수집기를 한 번 실행해 주세요."
    : orders?.savedAt ? "주문 자료 " + new Date(orders.savedAt).toLocaleString("ko-KR", {timeZone:"Asia/Seoul", dateStyle:"medium", timeStyle:"short"}) +
      " 기준. 판매자배송은 완료된 취소·반품을 뺐고, 로켓그로스는 쿠팡이 취소를 알려 주지 않아 실제보다 많을 수 있습니다."
    : "새 수집기가 한 번 실행되면 주문 금액이 표시됩니다.";
}
function registerDay(date) {
  if (saving || preview || pendingPreview || fileInput.files.length) {
    setMessage("import-error", "등록 중인 파일을 먼저 저장하거나 닫아 주세요.");
  } else {
    setMessage("import-error");
    dateInput.value = date;
    dateEdited = true;
    confirmDate.checked = false;
    setMessage("import-status", "WING 판매분석에서 " + dateText(date) + " 하루만 조회해 받은 엑셀을 고르세요.");
  }
  byId("import-form").scrollIntoView({block:"center"});
  fileInput.focus({preventScroll:true});
}
function showConflicts(list) {
  byId("conflicts").hidden=!list?.length;
  byId("conflict-list").replaceChildren(table(["날짜","자료","저장된 금액","새로 받은 금액","고르기"],(list??[]).map(r=>{
    const actions=element("div");
    actions.className="edit-actions";
    for(const [choice,label] of r.early?[["keep","이 금액이 맞음"]]:[["new","새 금액으로 바꾸기"],["keep","저장된 금액 유지"]]){
      const button=element("button",label);
      button.type="button";button.className="compact";
      button.addEventListener("click",async()=>{
        if(saving||reviewInProgress()||dirtySettings.size){
          byId("conflict-status").textContent="입력 중인 내용을 먼저 저장하거나 닫아 주세요.";
          return;
        }
        for(const b of byId("conflict-list").querySelectorAll("button"))b.disabled=true;
        try{
          refreshLedger(await postJson("/api/conflict",{kind:r.kind,date:r.date,choice},"금액을 저장하지 못했습니다."));
          byId("conflict-status").textContent="";
        }catch(error){
          byId("conflict-status").textContent=error.message;
          for(const b of byId("conflict-list").querySelectorAll("button"))b.disabled=false;
        }
      });
      actions.append(button);
    }
    if(r.early&&r.kind==="wing"){
      const again=element("button","파일 등록");
      again.type="button";again.className="compact";
      again.addEventListener("click",()=>registerDay(r.date));
      actions.append(again);
    }
    return [r.date,r.label,number(r.stored,"원"),r.early?"새벽 자료 · 다시 확인 필요":number(r.seen,"원"),actions];
  })));
}
byId("online-retry").addEventListener("click", async () => {
  const button=byId("online-retry");
  button.disabled=true;
  try {
    const result=await postJson("/api/online-retry", {}, "온라인 반영을 확인하지 못했습니다.");
    showOnline(result);
  } catch {
    byId("online-status").textContent="PC 장부 실행 상태를 확인하세요.";
  } finally { button.disabled=false; }
});
function showYesterday(info) {
  byId("yesterday").hidden = !info;
  if (!info) return;
  byId("yesterday-date").textContent = (info.day || previousDate(state.today)) + " · 어제 자료";
  byId("yesterday-result").replaceChildren(...[["쿠팡 API",info.api],["WING 판매",info.wing],
    ["광고센터",info.ads]].map(([name,value])=>element("div",name+" · "+value)));
  byId("yesterday-note").textContent = info.note || "로그인 만료 시 전용 Edge에서 다시 연결하세요. API 금액은 WING 판매에 더하지 않습니다.";
  for(const id of ["api-from","api-to"]){
    const input=byId(id);
    input.max=previousDate(state.today);
    if(!input.value)input.value=input.max;
  }
  byId("yesterday-bind").hidden = !info.setup;
  for (const button of byId("yesterday").querySelectorAll("button")) button.disabled=info.running;
}

async function checkYesterday(action,range={}) {
  if(!state?.yesterday)return;
  try {
    const next=await postJson("/api/yesterday",{action,...range},"어제 자료를 확인하지 못했습니다.");
    state.yesterday=next.yesterday;
    showYesterday(state.yesterday);
    if(state.yesterday.running)setTimeout(refreshInbox,1500);
  } catch { byId("yesterday-note").textContent="장부 서버를 확인해 주세요."; }
}
byId("api-period").addEventListener("submit",e=>{
  e.preventDefault();
  void checkYesterday("range",{from:byId("api-from").value,to:byId("api-to").value});
});
byId("gap-fetch").addEventListener("click",()=>{
  byId("gap-fetch").disabled=true;
  byId("gap-result").textContent="받는 중";
  void checkYesterday("gaps");
});
for(const action of ["begin","bind","retry","disable","all"]){
  byId("yesterday-"+action).addEventListener("click",()=>checkYesterday(action));
}

function renderStateNotices() {
  byId("smart").hidden=!!state.demo;
  byId("channel-panel").hidden=!!state.demo;
  if(!state.demo)showNaver(state.naver);
  showYesterday(state.yesterday);
  showOnline(state.online);
  byId("history-error").hidden = !state.historyError;
  byId("history-error").textContent = state.historyError==="missing"
    ? "전에 읽던 보관 파일(history.json)이 장부 폴더에 없습니다. 예전 판매 자료가 빠져 보이고 온라인 반영도 멈춥니다. 백업에서 되돌린 뒤 장부를 다시 여세요."
    : "보관 파일을 열지 못했습니다. 새로 저장한 PC 자료만 표시합니다.";
  byId("confirmed-error").hidden = !state.confirmedError;
  byId("review-error").hidden = !state.reviewError;
  showConflicts(state.review);
  showGaps(state.gaps, state.orders);
  byId("backup-error").hidden = !state.backup?.error;
  byId("backup-error").textContent = state.backup?.error ? "오늘 자동 백업을 하지 못했습니다. " + state.backup.error : "";
  byId("restored").hidden = !state.restored;
  byId("restored").textContent = !state.restored ? "" : state.restored.ok
    ? "백업 " + state.restored.name + "(으)로 되돌렸습니다. 되돌리기 전 장부는 백업 폴더의 " + state.restored.safety + "에 있습니다. 네이버는 그 뒤 날짜를 기간으로 다시 가져오세요."
    : "백업으로 되돌리지 못해 지금 장부를 그대로 열었습니다. 다른 백업을 골라 주세요.";
  byId("first-use").hidden = !state.initialRates;
  byId("backups").hidden = !!state.demo;
  byId("storage-path").textContent = state.path;
  byId("demo-notice").hidden = !state.demo;
  byId("inbox").hidden = !state.inbox;
  if (state.inbox) {
    byId("inbox-folder").textContent = state.inbox.folder;
    byId("inbox-last").textContent = state.inbox.lastSuccess || "아직 없음";
    byId("inbox-report-date").textContent = state.inbox.lastReportDate ? dateText(state.inbox.lastReportDate) : "아직 없음";
    setMessage("inbox-error", state.inbox.error);
  }
  renderReceipt();
  const downloads = !state.demo && state.downloads;
  byId("downloads").hidden = !downloads;
  if (downloads) {
    const parts = [`다운로드 폴더 자동 반영 ${downloads.enabled ? "켜짐" : "꺼짐"}`];
    if (downloads.enabled && downloads.masked) parts.push(`업체 ${downloads.masked}`);
    if (downloads.enabled && downloads.since) parts.push(`${dateText(downloads.since)} 광고분부터`);
    byId("downloads-state").textContent = parts.join(" · ");
    setMessage("downloads-error", downloads.error);
    downloadsStop.hidden = !downloads.enabled;
  }
}

function scopeTotal(day, channel) {
  if (!day) return null;
  const items = channel ? day.items.filter((item) => item.channel === channel) : day.items;
  const optionCount = new Set(items.map((item) => item.vendorItemId)).size;
  if (!channel) return { optionCount, quantity: day.quantity, amount: day.amount };
  return { optionCount, quantity: items.length ? sum(items, "quantity") : 0, amount: items.length ? sum(items, "amount") : 0 };
}

function totalValues(total) {
  return [number(total?.optionCount, "개"), number(total?.quantity, "개"), number(total?.amount, "원")];
}

function showPreview(result, scope) {
  const { day, previous, unchanged } = result;
  byId("preview-date").textContent = `${dateText(day.date)} · 가져올 범위 ${scopeLabels[scope]}`;
  const rows = [["전체", null], ...Object.entries(channelLabels).map(([channel, label]) => [label, channel])];
  const measures = ["옵션 수", "순판매량", "순매출"];
  const headings = previous
    ? ["판매방식", ...measures.map((label) => `기존 ${label}`), ...measures.map((label) => `미리보기 ${label}`)]
    : ["판매방식", ...measures];
  byId("preview-totals").replaceChildren(table(headings, rows.map(([label, channel]) => [
    label, ...(previous ? totalValues(scopeTotal(previous, channel)) : []), ...totalValues(scopeTotal(day, channel)),
  ])));
  const note = unchanged ? "이미 저장된 내용과 같습니다."
    : previous ? "저장 후의 이 날짜 전체 판매 내역입니다."
      : "새 날짜의 판매 내역을 추가합니다.";
  const changes = byId("preview-changes");
  changes.replaceChildren(element("p", note, "muted"));
  if (previous && !unchanged) appendChangedItems(changes, previous.items, day.items);
  appendPreviewItems(changes, day, "저장 후 옵션 내역");

  const warnings = byId("preview-warnings");
  warnings.replaceChildren();
  for (const warning of result.warnings ?? []) {
    if (typeof warning === "string") warnings.append(element("li", warning));
  }
  if (!Number.isFinite(day.amount)) warnings.append(element("li", "순매출 금액이 미확정입니다."));
  warnings.hidden = !warnings.childElementCount;
  saveButton.disabled = unchanged;
  byId("preview").hidden = false;
  byId("preview-title").focus();
}

function appendPreviewItems(target, day, label) {
  if (!day.items.length) return;
  const items = element("details");
  items.append(element("summary", `${label} ${day.items.length}줄`));
  const wrapper = element("div", undefined, "table-wrap");
  wrapper.append(table(itemHeadings, itemRows(day.items)));
  items.append(wrapper);
  target.append(items);
}

function appendChangedItems(target, before, after) {
  const itemKey = (item) => JSON.stringify([item.vendorItemId, item.channel, item.productName, item.grade]);
  const oldByKey = new Map(before.map((item) => [itemKey(item), item]));
  const newByKey = new Map(after.map((item) => [itemKey(item), item]));
  const keys = new Set([...oldByKey.keys(), ...newByKey.keys()]);
  const measures = [["quantity", "개"], ["amount", "원"], ["cancelQuantity", "개"], ["cancelAmount", "원"]];
  const rows = [];
  for (const key of keys) {
    const oldItem = oldByKey.get(key);
    const newItem = newByKey.get(key);
    if (oldItem && newItem && oldItem.name === newItem.name && measures.every(([field]) => oldItem[field] === newItem[field])) continue;
    const item = newItem ?? oldItem;
    const action = oldItem ? (newItem ? "변경" : "제외") : "추가";
    rows.push([
      itemName(item), item.vendorItemId, channelLabels[item.channel] || "—", item.grade || "—", action,
      ...measures.map(([field, unit]) => `${number(oldItem?.[field], unit)} → ${number(newItem?.[field], unit)}`),
    ]);
  }
  if (!rows.length) return;
  const details = element("details");
  details.append(element("summary", `바뀌는 옵션 내역 ${rows.length}줄`));
  const wrapper = element("div", undefined, "table-wrap");
  wrapper.append(table([...itemHeadings.slice(0, 4), "변경 내용", ...itemHeadings.slice(4)], rows));
  details.append(wrapper);
  target.append(details);
}

form.addEventListener("input", (event) => {
  if (saving) return;
  if (event.target === dateInput) dateEdited = true;
  if (event.target === dateInput || event.target === fileInput || event.target === wingScope) confirmDate.checked = false;
  byId("confirm-copy").textContent = wingScope.value === "all"
    ? "WING에서 위 날짜 하루만 조회했고 전체 판매방식을 선택했습니다."
    : `WING에서 위 날짜 하루만 조회했고 ${scopeLabels[wingScope.value]} 선택했습니다.`;
  clearPreview();
  setMessage("import-error");
  setMessage("import-status");
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state || saving) return;
  clearPreview();
  clearFilePreview();
  setMessage("import-error");
  setMessage("import-status");
  const file = fileInput.files[0];
  const date = dateInput.value;
  const scope = wingScope.value;
  if (!file || !/\.xlsx$/i.test(file.name)) {
    setMessage("import-error", "WING에서 내려받은 .xlsx 파일을 선택해 주세요.");
    return;
  }
  if (!date || !confirmDate.checked) {
    setMessage("import-error", "WING 조회일과 엑셀의 판매방식을 확인해 주세요.");
    return;
  }
  const controller = new AbortController();
  pendingPreview = controller;
  setMessage("import-status", "엑셀을 읽는 중입니다.");
  const fallback = "엑셀을 읽지 못했습니다. 장부가 실행 중인지 확인하고 다시 시도해 주세요.";
  try {
    const result = await request("/api/preview", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Ledger-Token": state.token,
        "X-Ledger-Date": date,
        "X-Ledger-Scope": scope,
      },
      body: file,
    }, fallback);
    if (pendingPreview !== controller) return;
    setMessage("import-status");
    showPreview(result, scope);
    preview = result;
  } catch (error) {
    if (pendingPreview !== controller) return;
    setMessage("import-status");
    displayError(error, fallback);
  } finally {
    if (pendingPreview === controller) pendingPreview = undefined;
  }
});

saveButton.addEventListener("click", async () => {
  if (!preview || preview.unchanged || saving) return;
  const { id, day } = preview;
  lockWrites(true);
  setMessage("import-error");
  setMessage("import-status", "장부에 저장하는 중입니다.");
  const fallback = "저장 결과를 확인하지 못했습니다. 엑셀을 다시 미리보기해 저장 여부를 확인해 주세요.";
  try {
    refreshLedger(await postJson("/api/save", { id }, fallback));
    clearPreview();
    fileInput.value = "";
    confirmDate.checked = false;
    selectMonth(day.date.slice(0, 7));
    selectDay(day.date);
    setMessage("import-status", `${dateText(day.date)} 판매 내역을 저장했습니다.`);
    byId("detail-title").focus();
  } catch (error) {
    clearPreview();
    setMessage("import-status");
    displayError(error, fallback);
  } finally {
    lockWrites(false);
  }
});

function postJson(path, body, fallback) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Ledger-Token": state.token },
    body: JSON.stringify(body),
  }, fallback);
}

filesForm.addEventListener("input", () => {
  if (saving) return;
  clearFilePreview();
  setMessage("files-status");
  setMessage("files-error");
});
filesSource.addEventListener("change", () => {
  filesInput.accept = fileExtensions[filesSource.value];
  filesInput.value = "";
});
filesForm.addEventListener("submit", (event) => {
  event.preventDefault();
  previewSettings(filesSource.value, filesInput.files[0]);
});
byId("initial-rates").addEventListener("click", () => {
  byId("ledger-inputs").open = true;
  previewSettings("initial", null);
});
async function previewSettings(source, file) {
  if (!state || saving) return;
  clearPreview();
  clearFilePreview();
  setMessage("files-error");
  setMessage("files-status");
  const extension = fileExtensions[source];
  if (source !== "initial" && (!file || !file.name.toLowerCase().endsWith(extension))) {
    setMessage("files-error", `이 자료의 ${extension} 파일을 선택해 주세요.`);
    return;
  }
  const controller = new AbortController();
  pendingFilePreview = controller;
  setMessage("files-status", "파일을 읽는 중입니다.");
  const fallback = "파일을 읽지 못했습니다. 장부를 다시 실행해 주세요.";
  try {
    const result = await request("/api/files", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Ledger-Token": state.token,
        "X-Ledger-Source": source,
        ...(source === "report" ? { "X-Ledger-Filename": encodeURIComponent(file.name) } : {}),
      },
      body: file,
    }, fallback);
    if (pendingFilePreview !== controller) return;
    filePreview = result;
    setMessage("files-status");
    byId("files-summary").textContent = result.summary;
    const options = byId("initial-options");
    options.replaceChildren();
    if (result.options) options.append(table(["옵션 ID", "상품", "등급", "개당 마진", "포함 택배비"],
      result.options.map(r => [r.id, r.name, r.grade, signed(r.unitMargin,"원"), number(r.parcel,"원")])));
    const warnings = byId("files-warnings");
    warnings.replaceChildren();
    for (const warning of result.warnings ?? []) {
      if (typeof warning === "string") warnings.append(element("li", warning));
    }
    if (result.unchanged) warnings.append(element("li", "이미 저장된 내용과 같습니다."));
    warnings.hidden = !warnings.childElementCount;
    const eligible = !state.demo && source === "report" && typeof result.eligibleDownloads === "string" && result.eligibleDownloads;
    enableDownloads.checked = false;
    byId("files-downloads").hidden = !eligible;
    byId("files-downloads-masked").textContent = eligible || "";
    updateFilesSave();
    byId("files-preview").hidden = false;
    byId("files-preview-title").focus();
  } catch (error) {
    if (pendingFilePreview !== controller) return;
    setMessage("files-status");
    setMessage("files-error", error instanceof TypeError ? fallback : error.message);
  } finally {
    if (pendingFilePreview === controller) pendingFilePreview = undefined;
  }
}

enableDownloads.addEventListener("change", updateFilesSave);
filesSave.addEventListener("click", async () => {
  const enable = wantsDownloadImports();
  if (!filePreview || (filePreview.unchanged && !enable) || saving) return;
  const { id } = filePreview;
  lockWrites(true);
  setMessage("files-error");
  setMessage("files-status", "장부에 저장하는 중입니다.");
  const fallback = "저장 결과를 확인하지 못했습니다. 파일을 다시 미리보기해 저장 여부를 확인해 주세요.";
  try {
    refreshLedger(await postJson("/api/save", enable ? { id, enableDownloads: true } : { id }, fallback));
    clearFilePreview();
    filesInput.value = "";
    setMessage("files-status", enable ? "저장했습니다. 다운로드 폴더의 상품광고 파일 자동 반영을 켰습니다." : "장부에 저장했습니다.");
  } catch (error) {
    clearFilePreview();
    setMessage("files-status");
    setMessage("files-error", error instanceof TypeError ? fallback : error.message);
  } finally {
    lockWrites(false);
    if (!filePreview) filesForm.querySelector("button[type=submit]").focus();
  }
});

filesDiscard.addEventListener("click", () => {
  clearFilePreview();
  filesForm.querySelector("button[type=submit]").focus();
});

function actionButton(label, action) {
  const button = element("button", label, "compact");
  button.type = "button";
  button.addEventListener("click", action);
  return button;
}

function renderEditBar(year) {
  const days = ledgerDays().filter(d => d.date.startsWith(year+"-"));
  const missing = days.filter(d => hasSale(d) && d.margin == null);
  byId("edit-month").textContent = Number(visibleMonth.slice(-2)) + "월 직접 수정";
  byId("missing-margins").replaceChildren(
    element("strong", year + "년 WING 마진 미반영 " + missing.length + "일"),
    ...missing.map(d => actionButton(d.date.slice(5).replace("-","/"), () => openManual(d.date,"wing"))));
  const edits = [];
  for (const day of days) {
    const label = day.date.slice(5).replace("-","/");
    if (day.manualMargin || day.manualAd != null) {
      edits.push(actionButton(label + (day.manualMargin ? " 판매" : "") + (day.manualAd != null ? " 광고" : ""),
        () => openManual(day.date,"wing")));
    }
    if (day.order?.manualMargin) edits.push(actionButton(label+" 주문", () => openManual(day.date,"order")));
  }
  byId("manual-list").hidden = !edits.length;
  byId("manual-title").textContent = "직접 입력한 내역 " + edits.length + "건 보기·수정";
  byId("manual-days").replaceChildren(...edits);
}

function editorValues() {
  const day = ledgerDays().find(d => d.date === manualDate.value);
  const sale = manualBasis.value === "order" ? day?.order : day;
  const originalAd = dayAd({...day,manualAd:undefined});
  return {day,sale,originalAd,automatic:sale?.manualMargin ? sale.automaticMargin : sale?.margin};
}

function updateManualPreview() {
  const {automatic,originalAd} = editorValues();
  manualParcel.disabled = !manualAmount.value;
  const margin = manualAmount.value ? manualAmount.valueAsNumber : automatic;
  const ad = manualAd.value ? manualAd.valueAsNumber : originalAd.value;
  const net = Number.isFinite(margin) && Number.isFinite(ad) ? margin - ad : null;
  byId("manual-net").textContent = "광고 차감 마진  " + (net === null ? "미확정" : signed(net,"원"));
  markSign(byId("manual-net"), net);
}

function loadManual() {
  setMessage("manual-error");
  const order = manualBasis.querySelector('option[value="order"]');
  order.disabled = !ledgerDays().find(d=>d.date===manualDate.value)?.order;
  if (order.disabled) manualBasis.value = "wing";
  const {sale,day,originalAd,automatic} = editorValues();
  manualAmount.value = sale?.manualMargin ? sale.margin : "";
  manualAd.value = day?.manualAd ?? "";
  manualParcel.value = sale?.parcel ?? 0;
  byId("manual-source").textContent = (sale && hasSale(sale)
    ? (manualBasis.value==="order" ? "잠정 주문액 " : "WING 매출 ") + number(sale.amount,"원") + " · " + number(sale.quantity,"개")
    : "판매 자료 없음 · 매출과 수량은 비워 둡니다") + " · 자동 마진 " + signed(automatic,"원");
  byId("manual-ad-source").textContent = originalAd.source
    ? (adLabels[originalAd.source] ?? "기존 엑셀") + " " + number(originalAd.value,"원") : "광고비 자료 없음";
  updateManualPreview();
}

function openManual(date,basis) {
  if (saving || !state) return;
  manualDate.max = state.today;
  manualDate.value = date;
  manualBasis.value = basis;
  loadManual();
  editor.showModal();
  manualAmount.focus();
  manualAmount.select();
}

byId("edit-daily").addEventListener("click", () => {
  const days = displayDays().filter(d => d.date.startsWith(visibleMonth) && d.date <= state.today);
  const pending = days.find(d => hasSale(d) && d.margin == null);
  const date = selectedDate || pending?.date || days.at(-1)?.date || visibleMonth+"-01";
  openManual(date > state.today ? state.today : date, orderMode ? "order" : "wing");
});
byId("day-edit").addEventListener("click", () => openManual(selectedDate,orderMode ? "order" : "wing"));
manualDate.addEventListener("change", loadManual);
manualBasis.addEventListener("change", loadManual);
manualAmount.addEventListener("input", updateManualPreview);
manualAd.addEventListener("input", updateManualPreview);
byId("manual-auto").addEventListener("click", () => {
  manualAmount.value = "";
  updateManualPreview();
});
byId("manual-original").addEventListener("click", () => {
  manualAd.value = "";
  updateManualPreview();
});
byId("manual-cancel").addEventListener("click", () => editor.close());
editor.addEventListener("cancel", e => { if (saving) e.preventDefault(); });
byId("manual-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (saving) return;
  if (reviewInProgress()) {
    setMessage("manual-error","파일 미리보기를 먼저 저장하거나 닫아 주세요.");
    return;
  }
  const date = manualDate.value, basis = manualBasis.value;
  const amount = manualAmount.value ? manualAmount.valueAsNumber : null;
  const ad = manualAd.value ? manualAd.valueAsNumber : null;
  const parcel = amount == null ? 0 : manualParcel.valueAsNumber;
  const {day,sale} = editorValues();
  if (amount == null && ad == null && !sale?.manualMargin && day?.manualAd == null) {
    setMessage("manual-error","수정할 마진이나 광고비를 입력해 주세요.");
    return;
  }
  lockWrites(true);
  const fallback = "저장 결과를 확인하지 못했습니다. 장부를 다시 열어 확인해 주세요.";
  try {
    const next = await postJson("/api/adjust", {kind:"manual",revision:state.revision,date,basis,amount,ad,parcel}, fallback);
    applyStateNotices(next);
    selectMonth(date.slice(0,7));
    orderMode = basis === "order";
    renderCalendar();
    selectDay(date);
    renderRates();
    editor.close();
    const message = dateText(date) + " " + (orderMode ? "잠정 주문" : "WING") + " 기준으로 저장했습니다.";
    setMessage("edit-status",message);
    byId("day-edited").textContent = message + " " + byId("day-edited").textContent;
    byId("detail-title").focus();
  } catch(error) {
    setMessage("manual-error",error instanceof TypeError ? fallback : error.message);
  } finally {
    lockWrites(false);
  }
});

function canReplaceForm(kind) {
  if (!dirtySettings.has(kind)) return true;
  if (!window.confirm("저장하지 않은 입력값이 있습니다. 입력값을 버리고 다른 항목을 열까요?")) return false;
  dirtySettings.delete(kind);
  return true;
}

byId("edit-options").addEventListener("click", () => {
  byId("option-overview").open = true;
  byId("option-overview").scrollIntoView({block:"start"});
});

function openExpense(month,category) {
  if (saving) return;
  byId("ledger-inputs").open = true;
  if (expenseMonth.value !== month || expenseCategory.value !== category) {
    if (!canReplaceForm("expense")) return;
    expenseMonth.value = month;
    expenseCategory.value = category;
    renderExpenses();
  }
  byId("expense-title").scrollIntoView({block:"start"});
  expenseAmount.focus();
  expenseAmount.select();
}
byId("edit-parcel").addEventListener("click", () => openExpense(visibleMonth,"택배비"));
byId("edit-expenses").addEventListener("click", () => openExpense(visibleMonth,"월세"));

function renderExpenses(keepInput = false) {
  const entries = (state.expenses ?? []).filter((entry) => entry.month === expenseMonth.value);
  const current = entries.find((entry) => entry.category === expenseCategory.value);
  if (!keepInput) expenseAmount.value = current?.amount ?? "";
  const target = byId("expense-list");
  byId("expense-total").textContent = expenseMonth.value + " 비용 합계  " + number(sum(entries,"amount"),"원");
  if (!entries.length) {
    target.replaceChildren(element("p", "이달에 저장된 비용이 없습니다.", "muted"));
    return;
  }
  target.replaceChildren(table(["항목","합계","수정","직접 입력 취소"], entries.map(entry => {
    const edit = actionButton("수정", () => openExpense(entry.month,entry.category));
    edit.setAttribute("aria-label",entry.category+" 수정");
    const label = entry.original == null ? "등록 취소" : "원본 " + number(entry.original,"원") + " 복원";
    const undo = actionButton(label, () => {
      if (saving || !canReplaceForm("expense")) return;
      void adjust("expense", {month:entry.month,category:entry.category,amount:null,reset:true},
        entry.month + " " + entry.category + " 직접 입력을 취소했습니다.");
    });
    return [entry.category,number(entry.amount,"원"),edit,entry.edited ? undo : "—"];
  })));
}

function fillRate(rate) {
  setMessage("rate-status");
  setMessage("rate-error");
  byId("rate-id").value = rate.id;
  byId("rate-name").value = rate.name;
  byId("rate-grade").value = rate.grade ?? "";
  rateFrom.value = rate.from;
  byId("rate-amount").value = rate.unitMargin ?? "";
  byId("rate-parcel").value = rate.parcel ?? 0;
  byId("rate-title").scrollIntoView({block:"start"});
  byId("rate-amount").focus();
  byId("rate-amount").select();
}

function renderRates() {
  const rates = state.rates ?? [];
  const target = byId("rate-list");
  if (!rates.length) {
    target.replaceChildren(element("p", "아직 지정 마진을 저장한 옵션이 없습니다.", "muted"));
    return;
  }
  const sorted = [...rates].sort((a, b) => b.from.localeCompare(a.from));
  const rows = sorted.map((rate) => {
    const button = element("button", "이 값 불러오기", "compact");
    button.type = "button";
    button.addEventListener("click", () => { if (!saving && canReplaceForm("rate")) fillRate(rate); });
    return [rate.name, rate.id, rate.grade || "—", rate.from, rateLabel(rate), number(rate.parcel, "원"), button];
  });
  target.replaceChildren(table(["상품·옵션", "옵션 ID", "등급", "적용 시작일", "개당 마진", "포함 택배비", "입력칸에 불러오기"], rows));
}

async function adjust(kind, fields, confirmation) {
  if (!state || saving) return;
  clearPreview();
  clearFilePreview();
  lockWrites(true);
  setMessage(`${kind}-error`);
  setMessage(`${kind}-status`, "장부에 저장하는 중입니다.");
  const fallback = "저장 결과를 확인하지 못했습니다. 장부를 다시 열어 확인해 주세요.";
  try {
    const next = await postJson("/api/adjust", { revision: state.revision, kind, ...fields }, fallback);
    dirtySettings.delete(kind);
    refreshLedger(next);
    setMessage(`${kind}-status`, confirmation);
  } catch (error) {
    setMessage(`${kind}-status`);
    setMessage(`${kind}-error`, error instanceof TypeError ? fallback : error.message);
  } finally {
    lockWrites(false);
  }
}

expenseMonth.addEventListener("change", () => renderExpenses());
expenseCategory.addEventListener("change", () => renderExpenses());
byId("year-history").addEventListener("toggle", renderYear);
for (const id of ["wing-view","order-view"]) {
  byId(id).addEventListener("click", () => {
    orderMode = id === "order-view";
    renderCalendar();
    if (selectedDate) syncDayLink(selectedDate);
    renderDetail();
  });
}
byId("expense-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const category = expenseCategory.value;
  void adjust("expense", { month: expenseMonth.value, category, amount: expenseAmount.valueAsNumber }, expenseMonth.value + " " + category + " 합계를 저장했습니다.");
});
byId("rate-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void adjust("rate", {
    id: byId("rate-id").value.trim(),
    from: rateFrom.value,
    name: byId("rate-name").value.trim(),
    grade: byId("rate-grade").value.trim(),
    unitMargin: byId("rate-amount").valueAsNumber,
    parcel: byId("rate-parcel").valueAsNumber,
  }, "지정 마진을 저장했습니다.");
});

discardButton.addEventListener("click", () => {
  clearPreview();
  form.querySelector("button[type=submit]").focus();
});
previousMonth.addEventListener("click", () => shiftMonth(-1));
nextMonth.addEventListener("click", () => shiftMonth(1));
monthInput.addEventListener("change", () => selectMonth(monthInput.value));
byId("ad-center").addEventListener("click", () => changeAdMode("center"));
byId("ad-report").addEventListener("click", () => changeAdMode("report"));
byId("receipt-import").addEventListener("click", () => {
  byId("ledger-inputs").open = true;
  filesSource.focus();
});
missingDate.addEventListener("change", () => {
  const date = missingDate.value;
  if (!date || !ledgerDays().some(d=>d.date===date && !dayAd(d).source)) return;
  selectMonth(date.slice(0, 7));
  selectDay(date);
  missingDate.value = "";
  byId("detail-title").focus();
});
byId("calendar").addEventListener("click", (event) => {
  const button = event.target.closest("button.day");
  if (!button) return;
  selectDay(button.dataset.date === selectedDate ? "" : button.dataset.date);
  if (selectedDate) {
    byId("detail-title").focus({preventScroll:true});
    byId("day-detail").scrollIntoView({block:"start"});
  }
});
byId("detail-date").addEventListener("change", event => {
  if (event.target.value && event.target.validity.valid) showDay(event.target.value);
  else event.target.value = selectedDate;
});
for (const [id, offset] of [["day-prev",-1],["day-next",1]]) {
  byId(id).addEventListener("click", () => {
    const d = calendarDate(selectedDate);
    d.setUTCDate(d.getUTCDate() + offset);
    showDay(d.toISOString().slice(0,10));
  });
}
byId("day-with-items").addEventListener("click", event => showDay(event.currentTarget.dataset.date));
byId("detail-basis").addEventListener("click", () => showDay(selectedDate, !orderMode));
function openLinkedDay() {
  const match = /^#(day|order)=(\d{4}-\d{2}-\d{2})$/.exec(location.hash);
  if (match && state) showDay(match[2], match[1] === "order");
}
window.addEventListener("hashchange", openLinkedDay);
byId("close-detail").addEventListener("click", () => {
  const selected = byId("calendar").querySelector('[aria-expanded="true"]');
  selectDay("");
  selected?.focus();
});

async function initialize() {
  const fallback = "장부를 열지 못했습니다. 장부를 다시 실행해 주세요.";
  try {
    applyStateNotices(await request("/api/state", {}, fallback));
    // 어제의 WING 파일을 받아도 월 비용과 새 단가는 오늘의 연월에서 시작한다.
    rateFrom.value = state.today;
    const firstDemoDate = state.demo && state.ledger?.[0]?.date;
    selectMonth((firstDemoDate || state.today).slice(0, 7));
    changeAdMode("center");
    openLinkedDay();
    if (!selectedDate && state.demo && state.days.length === 1 && state.days[0].date.startsWith(visibleMonth)) {
      selectDay(state.days[0].date);
    }
    renderRates();
    monthInput.disabled = false;
    lockWrites(false);
  } catch (error) {
    byId("storage-path").textContent = "확인할 수 없음";
    displayError(error, fallback);
  }
}

byId("backup").addEventListener("click", async () => {
  byId("backup").disabled = true;
  try {
    const result = await postJson("/api/backup", {}, "장부를 백업하지 못했습니다.");
    setMessage("backup-result", "백업을 확인했습니다. " + (result.files ? "파일 " + result.files.length + "개 · " : "") + "위치 " + result.path);
  } catch (error) {
    setMessage("backup-result", error.message);
  } finally {
    byId("backup").disabled = false;
  }
});

const setText = value => value ? `${number(value.days, "일")} · 순매출 ${number(value.amount, "원")} · 최근 ${value.last ?? "없음"}` : "없음";
function showRestore({current, backups, pending}) {
  byId("restore").hidden = false;
  byId("restore-current").textContent = "지금 장부 · 쿠팡 " + setText(current?.cp) + " · 네이버 " + setText(current?.naver);
  byId("restore-cancel").hidden = !pending;
  byId("restore-status").textContent = pending
    ? pending + "(으)로 되돌릴 준비가 됐습니다. PC 장부 창을 닫았다가 다시 열면 바뀝니다. 지금부터 입력하는 내용은 되돌린 장부에 남지 않습니다."
    : backups.length ? "" : "아직 백업이 없습니다.";
  byId("restore-list").replaceChildren(table(["백업한 때", "종류", "쿠팡", "네이버", "보관 자료", "고르기"], backups.map(b => {
    const when = new Date(b.savedAt).toLocaleString("ko-KR", {timeZone:"Asia/Seoul", dateStyle:"medium", timeStyle:"short"});
    if (b.broken) return [when, b.kind, "읽을 수 없음", "", "", ""];
    const button = element("button", b.name === pending ? "선택함" : "이 백업으로");
    button.type = "button"; button.className = "compact"; button.disabled = b.name === pending;
    button.addEventListener("click", async () => {
      if (!button.dataset.armed) {
        button.dataset.armed = "1";
        button.textContent = "이 뒤에 입력한 내용은 빠집니다. 한 번 더 누르세요";
        return;
      }
      await restoreAction(b.name);
    });
    return [when, b.kind, setText(b.cp), setText(b.naver), b.archived ? number(b.archived, "일") : "없음", button];
  })));
}
async function loadBackups() {
  const response = await fetch("/api/backups", {cache:"no-store"});
  if (!response.ok) throw new Error("백업 목록을 읽지 못했습니다.");
  showRestore(await response.json());
}
async function restoreAction(name) {
  try {
    await postJson("/api/restore", {name}, "백업을 준비하지 못했습니다.");
    await loadBackups();
  } catch (error) { byId("restore").hidden = false; byId("restore-status").textContent = error.message; }
}
byId("restore-cancel").addEventListener("click", () => restoreAction(null));
byId("backup-list").addEventListener("click", async () => {
  byId("backup-list").disabled = true;
  try { await loadBackups(); }
  catch (error) { byId("restore").hidden = false; byId("restore-status").textContent = error.message; }
  finally { byId("backup-list").disabled = false; }
});

const dirtySettings = new Set();
for (const kind of ["rate", "expense"]) {
  byId(kind + "-form").addEventListener("input", (event) => {
    if (kind === "expense" && event.target !== expenseAmount) dirtySettings.delete(kind);
    else dirtySettings.add(kind);
  });
}

function reviewInProgress() {
  return !!(pendingPreview || pendingFilePreview || preview || filePreview);
}

async function updateAdImport({ path, body, status, errorStatus, pending, success, failure }) {
  if (!state || saving) return;
  setMessage(status);
  setMessage(errorStatus);
  if (reviewInProgress()) {
    setMessage(errorStatus, "열려 있는 가져오기 미리보기를 저장하거나 닫은 뒤 다시 시도해 주세요.");
    return;
  }
  if (dirtySettings.size) {
    setMessage(errorStatus, "입력 중인 월 비용이나 지정 마진을 먼저 저장해 주세요.");
    return;
  }
  lockWrites(true);
  setMessage(status, pending);
  try {
    refreshLedger(await postJson(path, body, failure));
    setMessage(status, success);
  } catch (error) {
    setMessage(status);
    setMessage(errorStatus, error instanceof TypeError ? failure : error.message);
  } finally {
    lockWrites(false);
  }
}

inboxRetry.addEventListener("click", () => {
  if (!state?.inbox) return;
  void updateAdImport({
    path: "/api/retry", body: {}, status: "inbox-retry-status", errorStatus: "inbox-retry-error",
    pending: "광고 폴더를 확인하는 중입니다.", success: "광고 폴더를 다시 확인했습니다.",
    failure: "광고 폴더를 확인하지 못했습니다. PC 장부 실행 창을 확인해 주세요.",
  });
});

downloadsStop.addEventListener("click", () => {
  if (!state?.downloads?.enabled) return;
  void updateAdImport({
    path: "/api/stop-downloads", body: { revision: state.revision },
    status: "downloads-status", errorStatus: "downloads-action-error",
    pending: "다운로드 폴더 자동 반영을 끄는 중입니다.", success: "다운로드 폴더 자동 반영을 껐습니다.",
    failure: "다운로드 폴더 자동 반영을 끄지 못했습니다. 다시 시도해 주세요.",
  });
});

function canRefresh() {
  return state && !state.demo && !editor.open && (state.receipt || state.inbox || state.downloads) && !document.hidden &&
    !saving && !reviewInProgress() && !dirtySettings.size &&
    !document.activeElement?.closest("#expense-form, #rate-form");
}

let refreshing = false;
async function refreshInbox() {
  if (refreshing || !canRefresh()) return;
  const original = state;
  refreshing = true;
  try {
    const next = await request("/api/state", {}, "광고 수신 상태를 확인하지 못했습니다.");
    if (state !== original || !canRefresh()) return;
    // An idle window left open on New Year's Eve should follow the new month.
    // Keep the selected day, past months, pending imports and open forms in place.
    const todayMonth = next.today.slice(0, 7);
    if (visibleMonth === original.today.slice(0, 7) && visibleMonth !== todayMonth &&
        !selectedDate && !orderMode && !dateEdited && !fileInput.files.length && !confirmDate.checked &&
        !byId("ledger-inputs").open) {
      applyStateNotices(next);
      if (rateFrom.value === original.today) rateFrom.value = next.today;
      selectMonth(todayMonth);
      renderRates();
    } else if (next.today !== original.today || next.revision !== original.revision || next.token !== original.token ||
        JSON.stringify(next.days) !== JSON.stringify(original.days)) refreshLedger(next);
    else if (["today", "receipt", "inbox", "downloads", "online","yesterday","naver","review","reviewError","backup","gaps","orders"].some((key) => JSON.stringify(next[key]) !== JSON.stringify(original[key]))) {
      applyStateNotices(next);
    }
    setMessage("receipt-refresh-error");
  } catch {
    if (state === original && canRefresh()) {
      setMessage("receipt-refresh-error", "광고 수신 상태를 확인하지 못했습니다. PC 장부 실행 창을 확인해 주세요.");
    }
  } finally {
    refreshing = false;
  }
}

initialize().then(() => {
  if (!state || state.demo) return;
  void checkYesterday("auto");
  void loadNaver();
  setInterval(refreshInbox, 15000);
  document.addEventListener("visibilitychange", refreshInbox);
});

// The separate Smart Store day editor never submits to the WING import endpoint.
const shareLabels={none:"PC 전용",sales:"수량·매출만 공유",profit:"비용·마진까지 공유"};
let smartPreview=null,smartBusy=false;
function smartReset(){
  smartPreview=null;
  byId("smart-save").disabled=true;
  byId("smart-status").textContent="";
}
function renderSmart(days){
  const group=new Map();
  for(const day of days){
    const key=day.date.slice(0,7);
    if(!group.has(key))group.set(key,[]);
    group.get(key).push(day);
  }
  const rows=[];
  for(const [key,items] of [...group].reverse()){
    rows.push([key+" 합계",number(sum(items,"quantity"),"개"),number(sum(items,"amount"),"원"),"등록 "+items.length+"일"]);
    for(const d of [...items].reverse())rows.push([d.date,number(d.quantity,"개"),number(d.amount,"원"),shareLabels[d.scope]]);
  }
  byId("smart-days").replaceChildren(rows.length?table(["결제일","순수량","순매출","공유 설정"],rows):element("p","등록한 판매 자료가 없습니다."));
}
async function smartRequest(action){
  if(smartBusy||!state||state.demo)return;
  smartBusy=true;
  const status=byId("smart-status"),input=byId("smart-text"),share=byId("smart-share");
  input.disabled=share.disabled=true;
  const body=action==="preview"?{text:input.value,share:share.checked}:action==="save"?{id:smartPreview}:{};
  smartReset();
  try{
    const result=await postJson(action==="save"?"/api/save":"/api/smart-"+action,body,"스마트스토어 자료를 확인하세요.");
    if(result.days)renderSmart(result.days);
    if(action==="save")await loadNaver();
    if(action==="preview"){
      status.textContent=result.date+" · "+result.count+"줄 · "+number(result.quantity,"개")+" · "+
        (result.prior!=null?"기존 "+number(result.prior,"원")+" → ":"")+number(result.amount,"원")+
        " · 저장하면 "+shareLabels[result.scope]+(result.unchanged?" · 이미 저장한 자료입니다.":"");
      smartPreview=result.id;
      byId("smart-save").disabled=result.unchanged;
    }else if(action==="save"){
      input.value="";share.checked=false;
      status.textContent="스마트스토어 PC 장부에 저장했습니다. 쿠팡과 별도로 집계합니다.";
    }else if(action==="backup")status.textContent="백업 위치 "+result.path;
  }catch(error){status.textContent=error.message;}
  finally{smartBusy=false;input.disabled=share.disabled=false;}
}
byId("smart").addEventListener("toggle",()=>{if(byId("smart").open){void smartRequest("list");if(!navDirty)void loadNaver();}});
for(const name of ["text","share"])byId("smart-"+name).addEventListener("input",smartReset);
for(const action of ["preview","save","backup"])byId("smart-"+action).addEventListener("click",()=>smartRequest(action));

let navData={days:[],revision:0},navWorking=false,navDirty=false,navPending=false;
const nav=id=>byId("nav-"+id);
const navFields={goods:"매입원가 합계",fee:"수수료 합계",shipping:"택배비",ad:"광고비",extra:"기타 비용"};
function renderChannels(){
  byId("channel-month").textContent=visibleMonth;
  const root=byId("channel-view");
  if(!byId("channel-panel").open)return;
  const cp=ledgerDays().map(d=>({...d,ad:d.manualAd??d.center??d.report??d.archiveAd??null}));
  drawChannels(root,{cp,smart:navData.days.map(d=>({...d,stale:navData.naver?.outstanding?.includes(d.date)})),month:visibleMonth,expenses:state.expenses,today:state.today,
    confirmed:state.confirmedAds?.[visibleMonth]},openNaverCosts);
}
function openNaverCosts(date){
  byId("smart").open=true;
  if(!navDirty){nav("day").value=date;editNaver();}
  else nav("note").textContent="작성 중인 비용부터 저장하세요.";
  nav("day").scrollIntoView({block:"center"});
}
byId("channel-panel").addEventListener("toggle",()=>{if(state)renderChannels();});
function showNaver(value){
  nav("tools").hidden=!value;
  if(!value){nav("status").textContent="API 연결은 Windows 설치판에서 가능합니다.";return;}
  const failed=value.outstanding?.length;
  nav("badge").textContent=value.busy?" · 가져오는 중":failed?" · 확인 필요":value.connected?" · 연결됨":" · 미연결";
  const progress=value.busy&&value.progress?.total?value.current+" 확인 중 · "+value.progress.done+"일 / 전체 "+value.progress.total+"일":value.current;
  const resume=!value.busy&&value.resume?.dates?.length&&!value.message?.includes("남은 날짜")
    ?"기간 "+value.resume.from+"~"+value.resume.to+" 남은 날짜 "+value.resume.dates.length+"일 · 같은 기간으로 다시 누르면 이어서 받습니다.":"";
  nav("status").textContent=[value.message||"발급 정보를 입력하면 어제부터 확인합니다.",progress,resume,
    value.lastSuccess?"최근 성공 "+new Date(value.lastSuccess).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):"",
    value.checked?.length?"확인 "+value.checked.join(", "):"",failed?"실패·미확인 "+value.outstanding.join(", "):""].filter(Boolean).join(" · ");
  for(const id of ["recent","connect","range","disconnect"])nav(id).disabled=navWorking||value.busy||(id!=="connect"&&!value.connected);
  if(!value.connected)nav("setup").open=true;
  if(value.busy)navPending=true;
  else if(navPending&&!navWorking){navPending=false;void loadNaver();}
  // 받는 중에는 몇 초마다 진행 상황만 다시 읽는다.
  if(value.busy||navWorking)pollNaverSoon();
}
let navPoll=0;
function pollNaverSoon(){
  clearTimeout(navPoll);
  navPoll=setTimeout(async()=>{
    try{showNaver((await postJson("/api/smart-view",{},"네이버 장부를 확인하세요.")).naver);}catch{/* 다음 상태 확인 때 다시 본다 */}
  },3000);
}
function moneyInput(label,value,placeholder){
  const field=element("label",label+" ");
  const input=element("input");
  input.type="number";input.min="0";input.max="9999999999999";input.step="1";
  input.value=value??"";input.placeholder=placeholder;
  field.append(input);
  return {field,input};
}
function editNaver(){
  const d=navData.days.find(r=>r.date===nav("day").value);
  nav("costs").hidden=!d;
  nav("note").textContent="";
  navDirty=false;
  if(!d)return;
  nav("summary").textContent=(d.api?"API":"수기")+" · "+number(d.quantity,"개")+" · 순매출 "+number(d.amount,"원")+
    " · 지금 "+shareLabels[d.scope]+(d.open?" · 구매확정 전 주문이 있어 반품되면 줄어듭니다.":"")+(d.review?" · 취소·반품 또는 옵션을 확인하세요.":"");
  nav("publish").checked=d.share;
  nav("units").replaceChildren(...d.list.map(p=>{
    const {name,option}=naverNames(p);
    const {field,input}=moneyInput([name,option,p.id].filter(Boolean).join(" · ")+" · "+p.quantity+"개 · "+number(p.amount,"원")+(p.from?" · "+p.from+"부터":""),p.price,"개당 원가");
    input.dataset.sku=p.id;input.dataset.before=input.value;
    return field;
  }));
  nav("inputs").replaceChildren(...Object.entries(navFields).map(([key,label])=>{
    const auto=key==="fee"?d.autoFee:key==="goods"?d.autoGoods:key==="shipping"?d.autoShipping:null;
    const {field,input}=moneyInput(label,d.manual[key],auto!=null?"자동 "+number(auto,"원"):key==="extra"?"선택":"미입력");
    input.name=key;
    return field;
  }));
}
async function loadNaver(){
  try{
    const data=await postJson("/api/smart-view",{},"네이버 장부를 확인하세요.");
    showNaver(data.naver);
    if(navDirty){nav("note").textContent="조회가 끝났습니다. 작성 중인 내용을 저장한 뒤 새 자료를 확인하세요.";return;}
    const previous=nav("day").value;
    navData=data;
    const days=[...data.days].sort((a,b)=>b.date.localeCompare(a.date));
    nav("day").replaceChildren(...days.map(d=>new Option(d.date+" · "+number(d.amount,"원"),d.date)));
    const yesterday=new Date(Date.parse(state.today)-86400000).toISOString().slice(0,10);
    const pick=[previous,yesterday].find(date=>days.some(d=>d.date===date));
    if(pick)nav("day").value=pick;
    if(!days.length)nav("day").append(new Option("등록한 판매 자료 없음",""));
    if(!nav("from").value)nav("from").value=state.today.slice(0,8)+"01";
    if(!nav("to").value)nav("to").value=state.today;
    editNaver();
    renderChannels();
    renderNaverCalendar();
  }catch(e){nav("note").textContent=e.message;}
}
nav("revert").onclick=()=>{navDirty=false;nav("day").disabled=false;void loadNaver();};
nav("day").onchange=editNaver;
nav("costs").oninput=()=>{navDirty=true;nav("day").disabled=true;};
nav("costs").onsubmit=async e=>{
  e.preventDefault();
  const units={};
  const amount=input=>input.value===""?null:Number(input.value);
  for(const input of nav("units").querySelectorAll("input"))if(input.dataset.before!==input.value)units[input.dataset.sku]=amount(input);
  const body={units,revision:navData.revision,date:nav("day").value,share:nav("publish").checked};
  for(const input of nav("inputs").querySelectorAll("input"))body[input.name]=amount(input);
  try{
    await postJson("/api/smart-costs",body,"입력한 비용을 확인하세요.");
    navDirty=false;nav("day").disabled=false;
    await loadNaver();
    nav("note").textContent="저장했습니다. 통합 손익에서 확인하세요.";
  }catch(err){nav("note").textContent=err.message;}
};
async function runNaver(action){
  if(navWorking||!state)return;
  const body={action};
  if(action==="connect"){
    body.id=nav("id").value.trim();body.secret=nav("secret").value.trim();body.share=nav("share").checked;
    nav("id").value=nav("secret").value="";
  }
  if(action==="range"){body.from=nav("from").value;body.to=nav("to").value;}
  navWorking=true;
  nav("status").textContent="네이버 자료 확인 중…";
  pollNaverSoon();
  try{
    const result=await postJson("/api/naver",body,"네이버 연결 상태를 확인하세요.");
    if(result.connected)nav("setup").open=false;
    state.naver=result;
    navWorking=false;navPending=false;
    await loadNaver();
    showNaver(result);
  }catch(e){nav("status").textContent=e.message;}
  finally{navWorking=false;void refreshInbox();}
}
for(const action of ["connect","disconnect","recent","range"])nav(action).onclick=()=>runNaver(action);
for(const id of ["yesterday-all","yesterday-retry"])byId(id).addEventListener("click",()=>{
  if(state?.naver?.connected&&!state.naver.busy)void runNaver("recent");
});

// 네이버 결제일 자료, 또는 쿠팡+네이버 합계를 쿠팡과 같은 모양의 달력으로 보여 준다.
// 비용 입력은 위쪽 네이버 일별 비용을 그대로 쓴다.
const channelViews=["cp","naver","all"];
let channelView="cp",naverSelected="";
try{const saved=localStorage.getItem("calendar-channel");if(channelViews.includes(saved))channelView=saved;}catch{/* 저장소를 못 써도 쿠팡부터 연다 */}
function setChannelView(view){
  channelView=view;
  try{localStorage.setItem("calendar-channel",view);}catch{/* 다음에 쿠팡부터 열린다 */}
  renderCalendar();
  renderDetail();
  if(view!=="cp")byId("month-title").scrollIntoView({block:"nearest"});
}
for(const view of channelViews)byId("view-"+view).addEventListener("click",()=>setChannelView(view));
function naverOutstanding(){return navData.naver?.outstanding??state?.naver?.outstanding??[];}
function shownChannel(){return byId("month-section").dataset.channel;}
// 쿠팡 칸은 WING 판매 기준(주문 잠정 제외)으로 더한다.
function combinedMonth(nvDays){
  const nvIndex=new Map(nvDays.map(d=>[d.date,d]));
  const cpIndex=new Map(ledgerDays().filter(d=>d.date.startsWith(visibleMonth)&&d.date<=state.today).map(d=>[d.date,d]));
  return [...new Set([...nvIndex.keys(),...cpIndex.keys()])].sort()
    .map(date=>combinedDay(date,cpIndex.has(date)?ledgerTotals([cpIndex.get(date)]):null,nvIndex.get(date)??null))
    .filter(Boolean);
}
function renderNaverCalendar(){
  if(!state)return;
  const available=!state.demo&&(navData.days.length>0||!!state.naver?.connected);
  byId("channel-switch").hidden=!available;
  const view=available?channelView:"cp";
  byId("month-section").dataset.channel=view;
  byId("naver-cal").hidden=view==="cp";
  for(const v of channelViews)byId("view-"+v).setAttribute("aria-pressed",String(view===v));
  if(view==="cp")return;
  const combined=view==="all";
  if(naverSelected&&!naverSelected.startsWith(visibleMonth))naverSelected="";
  const [year,month]=visibleMonth.split("-").map(Number);
  byId("month-title").textContent=`${year}년 ${month}월 ${combined?"쿠팡+네이버":"네이버"} 일별 마진`;
  const nvDays=naverMonth(navData.days,visibleMonth,state.today,naverOutstanding());
  const days=combined?combinedMonth(nvDays):nvDays;
  const totals=naverTotals(days);
  const firstDay=calendarDate(`${visibleMonth}-01`);
  const monthEnd=new Date(firstDay);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth()+1,0);
  const daysInMonth=monthEnd.getUTCDate();

  byId("naver-amount-label").textContent=combined?"쿠팡+네이버 순매출":"네이버 순매출";
  byId("naver-amount").textContent=number(totals.amount,"원");
  byId("naver-ad").textContent=number(totals.ad,"원");
  const partial=totals.missingMargin>0&&totals.pricedCount>0;
  byId("naver-margin-label").textContent=partial?`판매 마진 · 일부 (${totals.pricedCount}/${days.length}일)`:"판매 마진";
  // 월 비용(보험료·대출이자 등)은 사업 전체 비용이라 합계 탭에서만 뺀다. 통합 손익과 같은 계산이다.
  const report=combined?channelReport({month:visibleMonth,today:state.today,expenses:state.expenses??[],confirmed:state.confirmedAds?.[visibleMonth],
    cp:ledgerDays().map(d=>({...d,ad:d.manualAd??d.center??d.report??d.archiveAd??null})),
    smart:navData.days.map(d=>({...d,stale:naverOutstanding().includes(d.date)}))}):null;
  byId("naver-final-box").hidden=!combined;
  const unpriced=(navData.products??[]).filter(p=>p.missing).length;
  byId("units-line").hidden=!navData.products?.length;
  byId("units-open-calendar").textContent="상품 원가 한 번에 입력"+(unpriced?" · 원가 없는 상품 "+unpriced+"개":"");
  for(const [id,value] of [["naver-margin",partial?totals.pricedMargin:totals.margin],["naver-net",totals.net],["naver-final",report?.month.all.margin??null]]){
    byId(id).textContent=signed(value,"원");
    markSign(byId(id),value);
  }

  // 같은 안내는 날짜를 모아 한 줄로 보여 준다.
  const groups=new Map();
  const add=(text,date)=>{if(!groups.has(text))groups.set(text,[]);groups.get(text).push(Number(date.slice(-2))+"일");};
  const known=new Set(days.map(d=>d.date));
  for(let i=1;i<=daysInMonth;i++){
    const date=`${visibleMonth}-${String(i).padStart(2,"0")}`;
    // 오늘 자료는 아직 모이는 중이라 빠진 날로 세지 않는다.
    if(date<state.today&&!known.has(date))add(combined?"쿠팡·네이버 모두 자료 없음":"네이버 자료 없음 · 기간 가져오기로 받으세요",date);
  }
  for(const d of days)for(const note of d.notes)if(!combined||d.date<state.today||!note.endsWith("자료 없음"))add(note,d.date);
  if(combined&&report)for(const w of report.totals.warnings)groups.set("월 비용 · "+w,[]);
  const box=byId("naver-missing");
  box.hidden=!groups.size;
  box.replaceChildren(element("strong","확인할 것 · 입력된 비용만 마진에 반영했습니다."),
    ...[...groups].map(([text,dates])=>element("div",dates.length?text+" · "+dates.join(", "):text)));
  const coverage=[`순판매량 ${number(totals.quantity,"개")}`];
  if(combined){
    coverage.push(`쿠팡 ${days.filter(d=>d.cp).length}일 · 네이버 ${days.filter(d=>d.nv).length}일 / ${daysInMonth}일`,
      "쿠팡은 WING 판매일, 네이버는 결제일 기준","주문 잠정 금액은 더하지 않습니다",
      "월 예상 마진 = 광고 차감 마진 − 월 비용(확인된 날만)");
  }else coverage.push(`결제일 ${days.length}/${daysInMonth}일 등록`,`광고비 ${totals.adCount}일 입력`,"결제일 기준 · 정산 전 잠정","쿠팡 월 비용은 더하지 않습니다");
  byId("naver-coverage").textContent=coverage.join("  ·  ");
  byId("naver-key").textContent=combined
    ?"날짜를 누르면 쿠팡과 네이버 금액이 나뉘어 열립니다. 판매 마진 = 쿠팡 판매 마진 + 네이버 판매 마진"
    :"결제일 기준 · 날짜를 누르면 상품별 판매와 비용이 열립니다. 판매 마진 = 순매출 − 매입원가 − 수수료 − 택배비 − 기타 비용";

  const index=new Map(days.map(d=>[d.date,d]));
  const startingColumn=(firstDay.getUTCDay()+6)%7;
  const dayClasses=["","","","","","saturday","sunday"];
  const heading=element("div",undefined,"week-head");
  heading.append(element("span","항목"));
  weekdays.forEach((day,i)=>heading.append(element("span",day,dayClasses[i])));
  heading.append(element("span","주간 합계"));
  const calendar=byId("naver-calendar");
  calendar.setAttribute("aria-label",(combined?"쿠팡+네이버":"네이버")+" 월별 판매 달력");
  calendar.replaceChildren(heading);
  const who=combined?"쿠팡+네이버":"네이버";
  for(let start=1-startingColumn;start<=daysInMonth;start+=7){
    const week=element("div",undefined,"week");
    const rowKey=element("div",undefined,"row-key");
    rowKey.append(element("span","날짜","day-number"));
    calendarLabels.forEach((label,i)=>rowKey.append(element("span",label,i===calendarLabels.length-1?"net":"")));
    week.append(rowKey);
    const weekDays=[];
    let daysInWeek=0;
    for(let column=0;column<weekdays.length;column++){
      const dayNumber=start+column;
      if(dayNumber<1||dayNumber>daysInMonth){
        const blank=element("div",undefined,"blank-day");
        blank.setAttribute("aria-hidden","true");
        week.append(blank);
        continue;
      }
      daysInWeek++;
      const date=`${visibleMonth}-${String(dayNumber).padStart(2,"0")}`;
      const day=index.get(date);
      if(day)weekDays.push(day);
      const cell=naverTotals(day?[day]:[]);
      const button=element("button",undefined,`day ${dayClasses[column]}`);
      button.type="button";
      button.dataset.date=date;
      button.setAttribute("aria-controls","naver-detail");
      button.setAttribute("aria-expanded",String(date===naverSelected));
      const label=element("span",dayNumber,"day-number");
      // 입력할 비용은 아래 '확인할 것'에 모으고, 칸에는 판매처 자료가 빠졌거나 금액이 바뀔 수 있는 날만 ●로 표시한다.
      const flags=day?.notes.filter(n=>!n.endsWith("미입력")&&!n.endsWith("대기")&&(date<state.today||!n.endsWith("자료 없음")))??[];
      if(flags.length){
        const mark=element("span"," ●","warning-mark");
        mark.setAttribute("aria-hidden","true");
        mark.title=flags.join(" · ");
        label.append(mark);
      }
      if(day?.notes.length)button.title=day.notes.join("\n");
      button.setAttribute("aria-label",`${dateText(date)} ${weekdays[column]}요일, `+(day
        ?`${who} 순판매량 ${number(cell.quantity,"개")}, 순매출 ${number(cell.amount,"원")}, 판매 마진 ${signed(cell.margin,"원")}, 광고비 ${number(cell.ad,"원")}, 광고 차감 마진 ${signed(cell.net,"원")}${day.notes.length?", "+day.notes.join(" · "):""}`
        :who+" 자료 없음"));
      button.append(label);
      appendCalendarValues(button,cell);
      button.addEventListener("click",()=>selectNaverDay(date===naverSelected?"":date));
      week.append(button);
    }
    const total=element("div",undefined,"week-total");
    const sums=naverTotals(weekDays);
    const weekNumber=Math.floor((start+startingColumn-1)/7)+1;
    total.append(element("span",`${weekNumber}주차 · 판매 ${sums.salesCount}/${daysInWeek} · 광고 ${sums.adCount}`,"day-number"));
    appendCalendarValues(total,sums);
    week.append(total);
    calendar.append(week);
  }
  renderNaverDetail();
}
function selectNaverDay(date){
  naverSelected=date;
  for(const button of byId("naver-calendar").querySelectorAll("button.day"))
    button.setAttribute("aria-expanded",String(button.dataset.date===naverSelected));
  renderNaverDetail();
  if(date)byId("naver-detail").scrollIntoView({block:"start"});
}
function priceCell(p){
  if(!Number.isFinite(p.price))return "미입력";
  const cell=element("span",number(p.price,"원"));
  if(p.from)cell.append(element("small",p.from.slice(5).replace("-","/")+"부터"));
  return cell;
}
function renderNaverDetail(){
  const section=byId("naver-detail");
  const view=shownChannel();
  section.hidden=!naverSelected||view==="cp";
  if(section.hidden)return;
  const combined=view==="all";
  const raw=navData.days.find(d=>d.date===naverSelected);
  const day=raw&&naverDay(raw,naverOutstanding().includes(raw.date));
  byId("naver-detail-title").textContent=dateText(naverSelected)+(combined?" 쿠팡+네이버":" 네이버 결제일 판매");
  const target=byId("naver-products");
  byId("combined-links").hidden=!combined;
  byId("naver-detail-edit").hidden=combined||!day;
  const money=v=>Number.isFinite(v)?number(v,"원"):"미입력";
  if(combined){
    const cpDay=ledgerDays().find(d=>d.date===naverSelected);
    const both=combinedDay(naverSelected,cpDay?ledgerTotals([cpDay]):null,day||null);
    const row=(name,v)=>v?[name,number(v.quantity,"개"),number(v.amount,"원"),Number.isFinite(v.margin)?signed(v.margin,"원"):"마진 대기",
      Number.isFinite(v.ad)?number(v.ad,"원"):"광고 대기",Number.isFinite(v.net)?signed(v.net,"원"):"미확정"]:[name,"자료 없음","—","—","—","—"];
    const list=table(["판매처","순판매량","순매출","판매 마진","광고비","광고 차감 마진"],
      [row("쿠팡 (WING)",both?.cp&&{...both.cp,net:Number.isFinite(both.cp.margin)&&Number.isFinite(both.cp.ad)?both.cp.margin-both.cp.ad:null}),row("네이버 (결제일)",both?.nv)]);
    const foot=list.createTFoot().insertRow();
    const caption=element("th","합계");
    caption.scope="row";
    foot.append(caption);
    for(const value of row("",both).slice(1))foot.insertCell().textContent=value;
    target.replaceChildren(list);
    byId("naver-detail-costs").textContent="쿠팡 금액은 쿠팡 달력, 네이버 금액은 네이버 달력과 같습니다. 상품별 내역은 아래 단추로 봅니다.";
    byId("combined-cp").disabled=!cpDay;
    byId("combined-nv").disabled=!day;
    setMessage("naver-detail-warning",both?.notes.join(" · ")??"");
    return;
  }
  if(!day){
    target.replaceChildren(element("p","이 결제일의 네이버 자료가 없습니다. 위쪽 네이버 스마트스토어에서 기간 가져오기로 받으세요.","muted"));
    byId("naver-detail-costs").textContent="";
    setMessage("naver-detail-warning");
    return;
  }
  const rows=[...day.list].filter(p=>p.quantity!==0||p.amount!==0).sort((a,b)=>b.amount-a.amount).map(p=>[
    naverName(p),number(p.quantity,"개"),number(p.amount,"원"),priceCell(p),
    Number.isFinite(p.price)?number(p.price*p.quantity,"원"):"—"]);
  const list=table(["상품","순수량","순매출","개당 원가","원가"],rows);
  const foot=list.createTFoot().insertRow();
  const caption=element("th","합계");
  caption.scope="row";
  foot.append(caption);
  for(const value of [number(day.quantity,"개"),number(day.amount,"원"),"",number(day.costs.goods,"원")])foot.insertCell().textContent=value;
  target.replaceChildren(rows.length?list:element("p","판매 합계 0개 · 상품별 내역 없음","muted"));
  byId("naver-detail-costs").textContent=[`매입원가 ${money(day.costs.goods)}`,`수수료 ${money(day.costs.fee)}`,
    `택배비 ${money(day.costs.shipping)}`,`기타 ${money(day.costs.extra)}`,`판매 마진 ${Number.isFinite(day.margin)?signed(day.margin,"원"):"마진 대기"}`,
    `광고비 ${money(day.ad)}`,`광고 차감 마진 ${Number.isFinite(day.net)?signed(day.net,"원"):"미확정"}`].join(" · ");
  setMessage("naver-detail-warning",day.notes.join(" · "));
}
byId("naver-detail-close").addEventListener("click",()=>selectNaverDay(""));
byId("naver-detail-edit").addEventListener("click",()=>{if(naverSelected)openNaverCosts(naverSelected);});
byId("combined-cp").addEventListener("click",()=>{
  const date=naverSelected;
  if(!date)return;
  setChannelView("cp");
  showDay(date,false);
});
byId("combined-nv").addEventListener("click",()=>{
  if(!naverSelected)return;
  setChannelView("naver");
  byId("naver-detail").scrollIntoView({block:"start"});
});

// 네이버 상품 원가를 한 화면에서 넣는 창. 바꾼 줄만 보내고, 저장 전에는 장부를 바꾸지 않는다.
let unitRows=[],unitRevision=0,unitParcel=null,unitSaving=false;
// 그날 자료에 이름이 없어도 다른 날 받은 이름을 쓴다. 직접 적은 옵션 이름이 우선한다.
function naverNames(p){
  const known=navData.products?.find(v=>v.id===p.id);
  return {name:p.name||known?.name||"",option:known?.label||p.optionName||known?.optionName||""};
}
function naverName(p){
  const {name,option}=naverNames(p);
  const cell=element("div",[name||p.id,option].filter(Boolean).join(" · "));
  if(name)cell.append(element("small",p.id));
  return cell;
}
const unitAmount=input=>input.value.trim()===""&&!input.validity.badInput?null:Number(input.value||NaN);
function unitChanged(r){
  // 원가가 없던 상품은 시작일만 바꿔서는 저장할 것이 없다.
  const cost=r.cost.value!==r.beforeCost||r.cost.validity.badInput||(r.beforeCost!==""&&r.from.value!==r.beforeFrom);
  return {cost,label:r.label.value.trim()!==r.beforeLabel};
}
const parcelChanged=()=>byId("units-parcel").validity.badInput||byId("units-parcel").value!==unitParcel.price||
  (unitParcel.price!==""&&byId("units-parcel-from").value!==unitParcel.from);
const unitsDirty=()=>parcelChanged()||unitRows.some(r=>{const c=unitChanged(r);return c.cost||c.label;});
function markUnits(){
  let changed=0;
  for(const r of unitRows){
    const c=unitChanged(r),any=c.cost||c.label;
    r.row.classList.toggle("changed",any);
    r.row.hidden=byId("units-missing-only").checked&&!r.product.missing&&!any;
    if(any)changed++;
  }
  byId("units-count").textContent="상품 "+unitRows.length+"개 · 원가 없는 상품 "+unitRows.filter(r=>r.product.missing).length+"개 · 바꾼 줄 "+changed+"개";
}
function openUnits(){
  if(navDirty){
    byId("smart").open=true;
    nav("note").textContent="작성 중인 일별 비용을 먼저 저장하거나 취소하세요.";
    nav("note").scrollIntoView({block:"center"});
    return;
  }
  const products=navData.products??[];
  unitRevision=navData.revision;
  const parcel=(navData.shipping??[]).at(-1);
  const first=products.map(p=>p.first).sort()[0]??state.today;
  unitParcel={price:parcel?String(parcel.price):"",from:parcel?.from??first};
  byId("units-parcel").value=unitParcel.price;
  byId("units-parcel-from").value=unitParcel.from;
  byId("units-parcel-from").max=state.today;
  byId("units-paste").value="";
  byId("units-status").textContent="";
  byId("units-missing-only").checked=false;
  unitRows=products.map(product=>{
    const rate=product.rates.at(-1);
    const field=(type,value,label)=>{
      const input=element("input");
      input.type=type;input.value=value;input.setAttribute("aria-label",(product.name||product.id)+" "+product.id+" "+label);
      return input;
    };
    const cost=field("number",rate?String(rate.price):"","개당 원가");
    cost.min="0";cost.step="1";cost.placeholder="미입력";
    const from=field("date",rate?.from??product.first,"적용 시작일");
    from.max=state.today;
    // 네이버에서 받은 옵션 이름을 칸에 넣어 둔다. 고치면 적은 이름을, 비우면 다시 네이버 이름을 쓴다.
    const label=field("text",product.label||product.optionName,"옵션 이름");
    label.maxLength=200;label.placeholder=product.optionName||(product.option?"이름 없음":"옵션 없음");
    label.title=label.value;
    return {product,cost,from,label,beforeCost:cost.value,beforeFrom:from.value,beforeLabel:label.value};
  });
  const cells=unitRows.map(({product:p,cost,from,label})=>{
    const name=element("div",p.name||"상품명 없음");
    name.append(element("small",p.id));
    if(p.unknownOption)name.append(element("small","옵션 번호가 없는 주문이 있어 그날 매입원가 합계를 직접 넣어야 합니다."));
    const sold=element("div",number(p.quantity,"개")+" · "+number(p.amount,"원"));
    sold.append(element("small",p.first===p.last?p.first:p.first+" ~ "+p.last));
    const past=element("div",p.missing?"원가 없는 판매일 "+p.missing+"일":"입력됨");
    if(p.rates.length>1)past.append(element("small",p.rates.map(r=>r.from.slice(2)+" "+number(r.price,"원")).join(", ")));
    return [name,label,sold,cost,from,past];
  });
  const list=table(["상품","옵션 이름","판매","개당 원가","적용 시작일","상태"],cells);
  [...list.tBodies[0].rows].forEach((row,i)=>{unitRows[i].row=row;row.classList.toggle("needs-cost",unitRows[i].product.missing>0);});
  byId("units-rows").replaceChildren(products.length?list:element("p","네이버 판매 자료가 없습니다. 먼저 기간 가져오기로 받으세요.","muted"));
  markUnits();
  const nameless=products.filter(p=>p.askName).length;
  byId("units-nameless").hidden=!nameless||!navData.naver?.connected;
  byId("units-nameless-count").textContent="이름이 빠진 상품·옵션 "+nameless+"개";
  if(!byId("units").open)byId("units").showModal();
}
function closeUnits(){
  if(unitSaving||(unitsDirty()&&!confirmUnits))return askUnits();
  confirmUnits=false;
  byId("units").close();
}
let confirmUnits=false;
function askUnits(){
  if(unitSaving)return;
  confirmUnits=true;
  byId("units-status").textContent="저장하지 않은 내용이 있습니다. 버리려면 닫기를 한 번 더 누르세요.";
}
byId("units-names").addEventListener("click",async()=>{
  const status=byId("units-status");
  if(unitsDirty()){status.textContent="바꾼 내용을 먼저 저장하세요.";return;}
  if(navWorking||navData.naver?.busy){status.textContent="네이버 자료를 가져오는 중입니다. 끝난 뒤 다시 누르세요.";return;}
  unitSaving=true;byId("units-save").disabled=byId("units-names").disabled=true;
  status.textContent="네이버에서 이름을 가져오는 중입니다.";
  await runNaver("names");
  unitSaving=false;byId("units-save").disabled=byId("units-names").disabled=false;
  openUnits();
  status.textContent=nav("status").textContent.split(" · 최근 성공")[0];
});
for(const id of ["units-open","units-open-calendar"])byId(id).addEventListener("click",openUnits);
byId("units-close").addEventListener("click",closeUnits);
byId("units").addEventListener("cancel",e=>{e.preventDefault();closeUnits();});
byId("units-form").addEventListener("input",()=>{confirmUnits=false;markUnits();});
byId("units-fill").addEventListener("click",()=>{
  const {rows,errors}=parseUnitCosts(byId("units-paste").value,unitRows.map(r=>r.product));
  for(const row of rows){
    const target=unitRows.find(r=>r.product.id===row.id);
    target.cost.value=row.price;
    if(row.from)target.from.value=row.from;
  }
  confirmUnits=false;
  markUnits();
  byId("units-status").textContent=rows.length+"줄을 표에 채웠습니다. 확인한 뒤 한 번에 저장을 누르세요."+
    (errors.length?" 넣지 못한 줄 "+errors.length+"개 · "+errors.slice(0,5).join(", "):"");
});
byId("units-form").addEventListener("submit",async e=>{
  e.preventDefault();
  if(unitSaving)return;
  const status=byId("units-status"),rows=[],labels={};
  for(const r of unitRows){
    const c=unitChanged(r);
    if(c.label){
      const text=r.label.value.trim();
      labels[r.product.id]=text===r.product.optionName?"":text;
    }
    if(!c.cost)continue;
    const price=unitAmount(r.cost);
    if((price!==null&&(!Number.isSafeInteger(price)||price<0))||!r.from.value||r.from.value>state.today){
      status.textContent=(r.product.name||r.product.id)+" · 원가는 0 이상의 정수, 시작일은 오늘까지로 넣으세요.";
      r.row.hidden=false;(r.from.value&&r.from.value<=state.today?r.cost:r.from).focus();
      return;
    }
    rows.push({id:r.product.id,from:r.from.value,price});
  }
  const shipping=parcelChanged()?{from:byId("units-parcel-from").value,price:unitAmount(byId("units-parcel"))}:null;
  if(shipping&&(!shipping.from||shipping.from>state.today||(shipping.price!==null&&(!Number.isSafeInteger(shipping.price)||shipping.price<0)))){
    status.textContent="개당 택배비와 적용 시작일을 확인하세요.";
    byId("units-parcel").focus();
    return;
  }
  if(!rows.length&&!Object.keys(labels).length&&!shipping){status.textContent="바꾼 내용이 없습니다.";return;}
  unitSaving=true;byId("units-save").disabled=true;
  status.textContent="저장하는 중입니다.";
  try{
    await postJson("/api/smart-units",{revision:unitRevision,rows,labels,shipping},"저장 결과를 확인하지 못했습니다. 장부를 다시 열어 확인하세요.");
    await loadNaver();
    byId("units").close();
    nav("note").textContent="상품 원가를 저장했습니다.";
  }catch(error){status.textContent=error.message;}
  finally{unitSaving=false;byId("units-save").disabled=false;}
});
