import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { parseAds } from './ads.mjs';
import { InputError } from './wing.mjs';

const today = '2025-12-10';
const csv = (body) => Buffer.from(`날짜,집행 광고비(원),광고 전환매출\n${body}`);
const chartCsv = (body) => Buffer.from(`"DateTime","집행 광고비 (원)","광고 전환 매출 (원)"\n${body}`);

function xlsx(rows) {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const xmlText = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const sheet = rows.map((row, index) => {
    const number = index + 1;
    const cells = row.map((value, column) => {
      const address = `${String.fromCharCode(65 + column)}${number}`;
      return typeof value === 'number'
        ? `<c r="${address}"><v>${value}</v></c>`
        : `<c r="${address}" t="inlineStr"><is><t>${xmlText(value)}</t></is></c>`;
    }).join('');
    return `<row r="${number}">${cells}</row>`;
  }).join('');
  return Buffer.from(zipSync({
    '_rels/.rels': strToU8(`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="상품광고" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${main}"><sheetData>${sheet}</sheetData></worksheet>`),
  }));
}

const campaignHeader = ['날짜', '광고 유형', '캠페인 ID', '광고비', '광고 전환매출'];
const keywordHeader = [...campaignHeader, '광고집행 옵션ID', '키워드'];

test('업체 열이 있을 때만 파일명 및 자료 안의 다른 업체를 대조한다', async()=>{
  for(const col of ['업체 코드','vendorId','vendor_id']){
    const report=xlsx([[...campaignHeader,col],[20251101,'매출성장',1,300,0,'A12345678']]);
    await assert.rejects(parseAds(report,'report',today,'A87654321'),/업체 코드/);
    assert.equal((await parseAds(report,'report',today,'A12345678'))[0].amount,300);
  }
  await assert.rejects(parseAds(Buffer.from('날짜,집행 광고비(원),업체코드\n2025-11-01,100,A12345678\n2025-11-02,100,A11111111'),'center',today),/업체 코드/);
});

test('옵션·키워드 소계는 검산하고 신규 고객 광고가 섞인 자료를 거부한다', async () => {
  const line = ['20251101', '매출성장', '10', 800, 9000, '111', '신발'];
  for (const subtotal of [line.with(5, '합계'), line.with(6, '소계')]) {
    const data = await parseAds(xlsx([keywordHeader, line, subtotal]), 'report', today);
    assert.equal(data[0].amount, 800);
    await assert.rejects(parseAds(xlsx([keywordHeader, line, subtotal.with(3, 500)]), 'report', today));
  }
  for (const kind of ['광고 상품', '광고 상품 유형', '상품 유형']) {
    await assert.rejects(parseAds(xlsx([keywordHeader.with(1, kind), line,
      line.with(1, '신규 고객 광고').with(3, 300)]), 'report', today), /신규/);
  }
});

test('CSV의 집행 광고비를 0원도 포함해 날짜순으로 읽는다', async () => {
  const input = csv('2025-11-03,0,32000\n2025-11-01,"1,300",55000\n합계,1300,87000');
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), input]);
  assert.deepEqual(await parseAds(bytes, 'center', today), [
    { date: '2025-11-01', amount: 1300 },
    { date: '2025-11-03', amount: 0 },
  ]);
});

test('광고센터의 CP949 CSV를 읽는다', async () => {
  // CP949로 저장된 날짜,집행 광고비(원) 머리글과 가상 광고비 행입니다.
  const bytes = Buffer.from('B3AFC2A52CC1FDC7E020B1A4B0EDBAF128BFF8290A323032352D31312D30312C3830300A', 'hex');
  assert.deepEqual(await parseAds(bytes, 'center', today), [{ date: '2025-11-01', amount: 800 }]);
});

test('매출성장 차트 CSV에서 자정으로 표시된 하루 또는 연속 날짜의 광고비를 읽는다', async () => {
  assert.deepEqual(await parseAds(chartCsv('"2025-12-01 00:00:00",1200,3800'), 'center', today), [
    { date: '2025-12-01', amount: 1200 },
  ]);
  const input = chartCsv('"2025-12-01 00:00:00",1200,3800\n"2025-11-30 00:00:00",0,500\n"합계",1200,4300');
  assert.deepEqual(await parseAds(input, 'center', today), [
    { date: '2025-11-30', amount: 0 },
    { date: '2025-12-01', amount: 1200 },
  ]);
});

test('매출성장 차트 CSV의 자정 외 시각, 잘못된 날짜, 중복 날짜를 거부한다', async () => {
  for (const timestamp of ['2025-11-01 01:00:00', '2025-11-01 00:01:00', '2025-11-01 00:00:01',
    '2025-11-01', '2025-02-30 00:00:00', '2025-12-11 00:00:00']) {
    await assert.rejects(parseAds(chartCsv(`"${timestamp}",1200,3800`), 'center', today), /2행의 날짜/);
  }
  const duplicate = chartCsv('"2025-11-01 00:00:00",1200,3800\n"2025-11-01 00:00:00",0,500');
  await assert.rejects(parseAds(duplicate, 'center', today), /중복/);
});

test('매출성장 차트 CSV의 주별·월별 간격과 빠진 날짜를 거부한다', async () => {
  for (const date of ['2025-11-03', '2025-11-08', '2025-12-01']) {
    const input = chartCsv(`"2025-11-01 00:00:00",1200,3800\n"${date} 00:00:00",0,500`);
    await assert.rejects(parseAds(input, 'center', today), /연속된 날짜/);
  }
});

test('CSV의 중복 날짜, 잘못된 날짜와 숫자, 중복 합계를 거부한다', async () => {
  const invalid = [
    '2025-11-01,100,0\n20251101,100,0',
    '2025-02-30,100,0',
    '2025-12-11,100,0',
    '11/01,100,0',
    ',100,0',
    '2025-11-01,-10,0',
    '2025-11-01,"12,34",0',
    '2025-11-01,1,300,0',
    '2025-11-01,,0',
    '2025-11-01,100.5,0',
    '합계,100,0',
    '2025-11-01,100,0\n합계,110,0',
    '2025-11-01,100,0\n합계,100,0\n총계,100,0',
  ];
  for (const body of invalid) await assert.rejects(parseAds(csv(body), 'center', today), InputError);
});

test('신규 구매자 광고가 표시된 CSV를 거부한다', async () => {
  const bytes = Buffer.from('날짜,집행 광고비(원),광고 유형\n2025-11-01,800,신규 구매자 광고');
  await assert.rejects(parseAds(bytes, 'center', today), /신규/);
});

test('키워드 보고서는 옵션이 없는 비용과 0원도 합산하고 합계 행은 검산에 쓴다', async () => {
  const bytes = xlsx([
    keywordHeader,
    [20251103, '매출 최적화', 12, 0, 15000, 234, '가상 키워드'],
    ['2.0251101E7', '매출 최적화', 12, 200, 7000, '', '가상 키워드'],
    [20251101, '수동 성과형', 13, 800, 10000, 567, '다른 키워드'],
    ['총계', '', '', 1000, 32000],
  ]);
  assert.deepEqual(await parseAds(bytes, 'report', today), [
    { date: '2025-11-01', amount: 1000 },
    { date: '2025-11-03', amount: 0 },
  ]);
});

test('캠페인 보고서의 중복 행, 신규 고객 광고, 손상된 파일을 거부한다', async () => {
  const row = [20251101, '매출 최적화', 12, 200, 7000];
  assert.deepEqual(await parseAds(xlsx([campaignHeader, row]), 'report', today), [{ date: '2025-11-01', amount: 200 }]);
  await assert.rejects(parseAds(xlsx([campaignHeader, row, row]), 'report', today), /중복/);
  await assert.rejects(parseAds(xlsx([campaignHeader, row, [20251101, '신규 고객', 13, 50, 0]]), 'report', today), /신규/);
  await assert.rejects(parseAds(xlsx([campaignHeader, row, ['합계', '', '', 240]]), 'report', today), /합계/);
  await assert.rejects(parseAds(xlsx([campaignHeader, [20251131, '매출 최적화', 12, 200, 7000]]), 'report', today), /날짜/);
  await assert.rejects(parseAds(Buffer.from('가짜 엑셀'), 'report', today), InputError);
});
