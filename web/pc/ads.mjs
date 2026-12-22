import { readSheet } from 'read-excel-file/node';
import { delimitedReport, parseDailyReport, reportDate } from './lib/daily-reports.ts';
import { InputError } from './wing.mjs';

const clean = (value) => String(value ?? '').trim();
const heading = (value) => clean(value).toLowerCase().replace(/[\s()]/g, '');
const totalLabel = /^(?:합계|총계|전체합계|소계|total|grandtotal|subtotal)$/i;
const newCustomer = /신규(?:고객|구매)|첫구매|new(?:customer|buyer|purchase)|customeracquisition/i;
const dateNames = ['날짜', '일자', 'date'];
const kindNames = ['광고유형', '광고구분', '광고목표', '광고종류', '광고상품', '광고상품유형', '상품유형', '캠페인유형', '캠페인목표', '구분'];

function readCsv(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      text = new TextDecoder('euc-kr', { fatal: true }).decode(bytes);
    } catch {
      throw new InputError('CSV의 글자를 읽을 수 없습니다. 광고센터에서 내려받은 원본 파일을 선택해 주세요.');
    }
  }
  try {
    return delimitedReport(text);
  } catch (error) {
    throw new InputError(error.message);
  }
}

async function readWorkbook(bytes) {
  try {
    return await readSheet(bytes, 1);
  } catch {
    throw new InputError('상품광고 엑셀을 열지 못했습니다. 광고센터에서 내려받은 원본 .xlsx 파일을 선택해 주세요.');
  }
}

function pickColumn(headers, names, label) {
  const matches = headers.flatMap((value, index) => names.includes(value) ? [index] : []);
  if (matches.length > 1) throw new InputError(`${label} 열이 여러 개입니다. 원본 파일을 확인해 주세요.`);
  return matches[0] ?? -1;
}

function dayValue(value, chartDateTime) {
  if (chartDateTime) return clean(value).match(/^(\d{4}-\d{2}-\d{2}) 00:00:00$/)?.[1] ?? null;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  const text = clean(value);
  const scientific = text.match(/^(\d)(?:\.(\d{1,7})0*)?e\+?7$/i);
  const normalized = scientific ? scientific[1] + (scientific[2] ?? '').padEnd(7, '0') : text;
  const parts = normalized.match(/^(\d{4})(\d{2})(\d{2})(?:\.0+)?$/)
    ?? normalized.match(/^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})\.?$/);
  if (!parts) return null;
  const [, year, month, day] = parts;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function amountValue(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  const text = clean(value);
  if (!/^[₩￦]?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?\s*원?$/.test(text)) return null;
  const amount = Number(text.replace(/[,₩￦\s원]/g, ''));
  return Number.isSafeInteger(amount) ? amount : null;
}

export async function parseAds(buffer, source, today, expectedVendor, warnings = []) {
  if (source !== 'center' && source !== 'report') throw new InputError('광고 자료 종류를 선택해 주세요.');
  if (!reportDate(today)) throw new InputError('오늘 날짜를 확인해 주세요.');
  if (!buffer.length) throw new InputError('선택한 광고 파일이 비어 있습니다.');

  const center = source === 'center';
  const rows = center ? readCsv(buffer) : await readWorkbook(buffer);
  const headers = (rows[0] ?? []).map(heading);
  const dateColumn = pickColumn(headers, center ? [...dateNames, 'category', '카테고리', 'datetime'] : dateNames, '날짜');
  const chartDateTime = headers[dateColumn] === 'datetime';
  const spendColumn = pickColumn(headers, center ? ['집행광고비', '집행광고비원'] : ['광고비', '광고비원'], '광고비');
  const campaignColumn = pickColumn(headers, ['캠페인id'], '캠페인 ID');
  const campaignNameColumn = headers.indexOf('캠페인명');
  const vendorColumns = headers.flatMap((name,index) =>
    ['업체코드','업체id','판매자코드','vendorid','vendorcode'].includes(name.replace(/[_-]/g,'')) ? [index] : []);
  let vendor=expectedVendor;
  if (headers.some((name) => newCustomer.test(name) && /(?:광고(?:비원?)?|캠페인)$/.test(name))) {
    throw new InputError('신규 구매 고객 광고 자료입니다. 매출성장 광고 자료를 선택해 주세요.');
  }
  const expectedCampaignColumn = center ? campaignColumn === -1 : campaignColumn >= 0;
  if (dateColumn === -1 || spendColumn === -1 || !expectedCampaignColumn) {
    throw new InputError(center
      ? '광고센터 매출성장 화면의 CSV에서 날짜와 집행 광고비 열을 확인해 주세요.'
      : '상품광고 일별 엑셀에서 날짜, 캠페인 ID, 광고비 열을 확인해 주세요.');
  }

  const kindColumns = headers.flatMap((name, index) => kindNames.includes(name) ? [index] : []);
  const totalColumns = headers.flatMap((name, index) =>
    kindNames.includes(name) || /캠페인|옵션|키워드|광고그룹|광고상품|노출영역/.test(name) ? [index] : []);
  const kindMarkers = [dateColumn, campaignNameColumn, ...kindColumns].filter((index) => index >= 0);
  const days = new Map();
  const totals = new Map();
  const detailRows = new Set();
  let sum = 0;

  for (const [index, row] of rows.slice(1).entries()) {
    if (row.every((value) => !clean(value))) continue;
    const line = index + 2;
    if (center && row.slice(headers.length).some((value) => clean(value))) {
      throw new InputError(`${line}행에 머리글이 없는 값이 있습니다. CSV의 쉼표와 따옴표를 확인해 주세요.`);
    }
    if (kindMarkers.some((column) => newCustomer.test(heading(row[column])))) {
      throw new InputError(`${line}행에 신규 구매 고객 광고가 있습니다. 매출성장 광고 자료를 선택해 주세요.`);
    }
    const grandTotal = totalLabel.test(heading(row[dateColumn]));
    const subtotal = totalColumns.some((column) => totalLabel.test(heading(row[column])));
    for (const col of vendorColumns) {
      const value=clean(row[col]).toUpperCase();
      if ((grandTotal || subtotal) && (!value || totalLabel.test(heading(value)))) continue;
      if (!value || value==='-' || (vendor && vendor!==value))
        throw new InputError(`${line}행의 업체 코드가 비어 있거나 일치하지 않습니다. 같은 업체의 원본을 확인해 주세요.`);
      vendor=value;
    }
    const date = grandTotal ? null : dayValue(row[dateColumn], chartDateTime);
    if (!grandTotal && (!reportDate(date) || date > today)) {
      throw new InputError(`${line}행의 날짜를 확인해 주세요. 연도가 포함된 일별 자료가 필요합니다.`);
    }
    const amount = amountValue(row[spendColumn]);
    if (amount === null) throw new InputError(`${line}행 광고비를 확인해 주세요. 광고비는 0원 이상으로 입력되어야 합니다.`);

    if (grandTotal || subtotal) {
      if (totals.has(date)) throw new InputError(`${line}행에 같은 범위의 광고비 합계가 두 번 나옵니다.`);
      totals.set(date, { line, amount });
      continue;
    }
    if (center && days.has(date)) throw new InputError(`${line}행에 ${date} 집행 광고비가 중복되어 있습니다.`);
    if (!center) {
      const campaignId = clean(row[campaignColumn]);
      if (!campaignId || campaignId === '-') throw new InputError(`${line}행의 캠페인 ID를 확인해 주세요.`);
      const detail = JSON.stringify(row.map((cell, column) => column === dateColumn ? date : column === spendColumn ? amount : clean(cell)));
      if (detailRows.has(detail)) throw new InputError(`${line}행 상품광고 내역이 중복되어 있습니다.`);
      detailRows.add(detail);
    }
    const dayAmount = (days.get(date) ?? 0) + amount;
    sum += amount;
    if (!Number.isSafeInteger(dayAmount) || !Number.isSafeInteger(sum)) {
      throw new InputError(`${line}행까지 광고비 합계가 너무 큽니다. 파일의 금액을 확인해 주세요.`);
    }
    days.set(date, dayAmount);
  }

  if (!days.size) throw new InputError('날짜별 광고비가 없습니다. 날짜별 자료를 선택해 주세요.');
  for (const [date, entry] of totals) {
    if ((date === null ? sum : days.get(date)) !== entry.amount) {
      throw new InputError(`${entry.line}행 광고비 합계와 날짜별 광고비를 더한 값이 다릅니다.`);
    }
  }
  const entries = [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (chartDateTime && entries.length===1) {
    warnings.push('차트에 날짜가 한 줄뿐입니다. 하루 전체 금액인지 직접 확인하거나 최근 7일의 일별 그래프를 받아 주세요.');
  }
  if (chartDateTime && entries.some(([date], index) =>
    index > 0 && Date.parse(date) - Date.parse(entries[index - 1][0]) !== 86_400_000)) {
    throw new InputError('광고 차트에 연속된 날짜가 필요합니다. 매출성장 화면에서 일별로 내려받아 주세요.');
  }
  if (!center) return entries.map(([date, amount]) => ({ date, amount }));
  try {
    const reports = parseDailyReport([['날짜', '집행 광고비(원)'], ...entries], 'ads_growth', '');
    return reports.map(({ report_date: date, amount }) => ({ date, amount }));
  } catch (error) {
    throw new InputError(error.message);
  }
}
