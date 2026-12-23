import { readSheet } from 'read-excel-file/node';
import { parseDailyReport, reportDate, validReport } from './lib/daily-reports.ts';

export class InputError extends Error {}

export async function decodeWing(bytes) {
  if (!bytes.length) throw new InputError('선택한 파일이 비어 있습니다.');
  try {
    return await readSheet(bytes, 1);
  } catch {
    throw new InputError('엑셀을 열지 못했습니다. WING에서 내려받은 원본 .xlsx 파일을 선택해 주세요.');
  }
}

const clean = value => String(value ?? '').trim();
const heading = value => clean(value).toLowerCase().replace(/[\s()]/g,'');
const total = /^(합계|총계|전체합계|total)$/i;

// Keep the web importer as the source of sales/quantity. Gross and cancellation
// columns are independent checks and must never be deducted a second time.
export function wingDay(rows, date) {
  if (!reportDate(date)) throw new InputError('판매일을 확인해 주세요.');
  const headers = (rows[0] ?? []).map(v=>['판매일','판매일자','조회일'].includes(heading(v))?'날짜':heading(v));
  function column(key, required=false) {
    const i = headers.indexOf(key);
    if (i < 0 && required) throw new InputError('WING 옵션별 판매 엑셀의 옵션 ID, 판매방식, 매출(원), 판매량 열이 필요합니다.');
    if (i !== headers.lastIndexOf(key)) throw new InputError('중복된 열 이름을 확인해 주세요.');
    return i;
  }
  const idCol = column('옵션id',true);
  const channelCol = column('판매방식',true);
  const amountCol = column('매출원',true);
  const qtyCol = column('판매량',true);
  const grossCol = column('총매출원');
  const countCol = column('총판매수');
  const cancelCol = column('총취소금액원');
  const returnedCol = column('총취소된상품수');
  const gradeCol = headers.findIndex(h=>['상품등급','등급','상품상태'].includes(h));
  if (headers.filter(h=>['날짜','일자','date'].includes(h)).length > 1)
    throw new InputError('판매일 열이 여러 개입니다. 하루 전체 자료를 확인해 주세요.');
  const details = new Map();
  for (let i=1;i<rows.length;i++) {
    const row=rows[i];
    if (!row.some(cell=>clean(cell))) continue;
    const id=clean(row[idCol]);
    if (total.test(id.replace(/\s/g,''))) continue;
    const fail=what=>{throw new InputError((i+1)+'행의 '+what+' 항목을 확인해 주세요.');};
    if (!/^\d{1,30}$/.test(id) || typeof row[idCol]==='number' && !Number.isSafeInteger(row[idCol])) fail('옵션 ID');
    const channel=heading(row[channelCol]);
    if (!['판매자배송','로켓그로스'].includes(channel)) fail('판매방식');
    const key=(channel==='판매자배송'?'seller':'growth')+':'+id;
    if (details.has(key)) fail('중복 옵션 ID');
    function integer(col) {
      if (col<0) return undefined;
      const raw=clean(row[col]);
      if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(raw)) fail(headers[col]);
      const n=Number(raw.replaceAll(',',''));
      if (!Number.isSafeInteger(n)) fail(headers[col]);
      return n;
    }
    const amount=integer(amountCol), qty=integer(qtyCol);
    const gross=integer(grossCol), count=integer(countCol);
    const cancelAmount=integer(cancelCol), cancelQuantity=integer(returnedCol);
    if (cancelAmount>0 || cancelQuantity>0 || gross<0 || count<0) fail('판매·취소 부호');
    if (gross!==undefined && cancelAmount!==undefined && gross+cancelAmount!==amount) fail('총매출과 취소 반영 매출');
    if (count!==undefined && cancelQuantity!==undefined && count+cancelQuantity!==qty) fail('총판매수와 취소 반영 판매량');
    const grade=clean(row[gradeCol]).slice(0,60);
    details.set(key,{...(grade && {grade}),...(cancelAmount!==undefined && {cancelAmount}),...(cancelQuantity!==undefined && {cancelQuantity})});
  }
  if (!details.size) throw new InputError('판매 자료가 비어 있어 저장하지 않았습니다.');
  let reports;
  try { reports=parseDailyReport([headers,...rows.slice(1)],'wing_products',date); }
  catch (error) { throw new InputError(error.message); }
  const [r]=reports;
  if (reports.length!==1 || r.report_date!==date) throw new InputError('선택한 판매일과 같은 하루의 자료만 등록해 주세요.');
  if (!validReport(r,date) || details.size!==r.sales_items.length) throw new InputError('옵션별 금액과 수량을 검산할 수 없습니다.');
  const items=r.sales_items.map(item=>({...item,...details.get(item.channel+':'+item.vendorItemId)}))
    .sort(compareItems);
  return {date,quantity:r.quantity,amount:r.amount,items};
}

function compareItems(a,b) {
  return a.vendorItemId.localeCompare(b.vendorItemId)||a.channel.localeCompare(b.channel);
}

export function mergeDay(day, previous, scope) {
  if (scope==='all') return day;
  if (!['seller','growth'].includes(scope)||day.items.some(item=>item.channel!==scope))
    throw new InputError('파일의 판매방식과 선택한 범위가 다릅니다.');
  const items=[...day.items,...(previous?.items??[]).filter(item=>item.channel!==scope)].sort(compareItems);
  const amount=items.reduce((v,i)=>v+i.amount,0), quantity=items.reduce((v,i)=>v+i.quantity,0);
  if (!Number.isSafeInteger(amount)||!Number.isSafeInteger(quantity)) throw new InputError('판매 합계를 확인해 주세요.');
  return {date:day.date,quantity,amount,items};
}
