import { pcSnapshotResponse } from "@/lib/pc-snapshot";
import { pcClosingMonth } from "@/lib/pc-closing";
import Link from "next/link";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot, supabaseEnabled, type Snapshot } from "@/lib/data";
import { channelNames, salesMonthDays } from "@/lib/daily-sales";
import { closeMonth, missingCoverage, type ClosingInput } from "@/lib/closing";
import { won } from "@/lib/format";
import { loadLedger } from "@/lib/supabase/load";
import { loadDailyReports } from "@/lib/supabase/daily";
import { loadSellingCosts } from "@/lib/supabase/selling-costs";
import Compare from "./Compare";

export const dynamic = "force-dynamic";
const money = (v:number|null)=>v===null ? "미확정" : won(v);

async function source(snapshot:Snapshot,month:string):Promise<ClosingInput|null> {
  if (!supabaseEnabled()) return snapshot.mode==="mock" ? snapshot.demoClosing?.[month] ?? null : null;
  const bound=!!process.env.PC_LEDGER_VIEWER;
  const [{raw,meta},reports,costs] = await Promise.all([
    loadLedger(),bound ? null : loadDailyReports(month,snapshot.today),loadSellingCosts(),
  ]);
  let pc;
  if(bound) {
    const response=await pcSnapshotResponse();
    if(!response.ok || meta.mode==="mock")return null;
    try {pc=pcClosingMonth(month,await response.json());} catch {return null;}
  }
  const own = (r:{source?:string})=>Boolean(r.source?.startsWith("mock"))===(meta.mode==="mock");
  return {raw:{...raw,orders:raw.orders.filter(own),claims:raw.claims.filter(own),sales:raw.sales.filter(own)},
    ...(pc??{days:salesMonthDays(month,reports ?? [])}),rules:costs?.rules ?? [],rates:costs?.rates ?? []};
}

export default async function Closing({searchParams}:{searchParams:Promise<{month?:string}>}) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData/>;
  const months=snapshot.months.filter(m=>m<snapshot.today.slice(0,7));
  const requested=(await searchParams).month;
  const month=requested && months.includes(requested) ? requested : months[0];
  const input=month && await source(snapshot,month);
  if (!input) return <main><section className="panel">월 마감에는 지난달 거래와 Wing 자료가 필요해요. 로그인한 장부에서 확인해 주세요.</section></main>;
  const report=closeMonth(month,snapshot.today,input);
  const {daily,totals,settlements}=report;
  const gaps = missingCoverage(snapshot.runs.find(r=>r.sections)?.sections,daily[0].date,daily.at(-1)!.date);
  const incomplete = gaps.length>0 || ["failed","pending"].includes(snapshot.runs[0]?.upload ?? "");
  const orders=daily.flatMap(d=>d.parts.flatMap(p=>p.lines.flatMap(l=>l.matches.map(o=>({
    day:d.date,channel:channelNames[p.channel],order:o.order_id,option:l.id,amount:o.net,
  })))));
  const sales=settlements.map(s=>({day:s.day,channel:s.channel?channelNames[s.channel]:"미분류",
    order:s.order_id??"",option:s.vendor_item_id,amount:Number(s.settlement_amount)}));
  return <main className="closing">
    <PageHeader snapshot={{...snapshot,months}} month={month} title={month+" 월 마감 대조"} basePath="/lab/closing"/>
    <section className="panel">
      <h2>Wing 순매출 − 순주문액</h2>
      <p className="panel-note">한국 날짜 기준입니다. 주문일과 Wing 판매일이 다를 수 있어요. 차이는 날짜·옵션별로 확인하고, 0원이어도 거래 원본과 대조하세요. 조회된 주문만 합산합니다.</p>
      {incomplete && <p className="warn">마감 미확정 · {gaps.length ? gaps.join(", ")+" 조회 기간 미확인" : "업로드 미확인"}. 아래 금액은 현재 장부에 있는 자료만 더한 값입니다.</p>}
      <Link href="/status" className="inline-link">수집 기간과 실패 확인</Link>
      {totals.map(t=><section key={t.channel}>
        <h3>{channelNames[t.channel]} · {money(t.diff)}{incomplete && t.diff!==null && " (잠정)"}</h3>
        <p>{t.channel==="growth"?"총주문":"순주문"} {money(t.net)} · Wing {money(t.wing)}</p>
        <p>차이 절댓값 합 {money(t.absolute)} · 파일 누락 {t.missing}일</p>
        <p>인식일 정산 {money(t.settlement)} · 잠정 판매 마진 {money(t.margin)}</p>
      </section>)}
      <p>정산 전체 {money(report.settlementTotal)} · 미분류 {settlements.length?money(report.unclassifiedAmount):"자료 없음"}</p>
      <a href="#settlement-lines" className="inline-link">거래 대조 필요 {report.review}줄 보기</a>
      <p className="panel-note">판매자배송은 완료 취소·반품을 주문일에서 뺍니다. 로켓그로스는 결제일 기준이며 취소·반품 수집이 없어 총주문액만 비교합니다. 정산은 주문과 연결된 건만 분류합니다.</p>
      {report.unmatched.map(([key,c])=><p key={key} className="warn">수집 범위 내 주문 미연결 또는 초과 반품 {key} · {c.left}개 · 접수 {[...c.receipts].join(", ")}</p>)}
    </section>
    <section className="panel">
      <h2>광고비와 판매 마진 · 잠정</h2>
      {input.pcUpdated && <p>PC 장부 반영 {new Date(input.pcUpdated).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</p>}
      {report.confirmed && <p>월 확정 광고비 적용 · 일별 합계 {money(report.dailyAds)} · 일별 금액은 재배분하지 않습니다.</p>}
      <p>집행 광고비 {money(report.ads)} · Wing 매출에서 차감 후 {money(report.afterAds)}</p>
      <p>판매 마진 {money(report.margin)} · 광고비 차감 후 {money(report.afterMargin)}</p>
      {report.manualAds && <p className="warn">비용 장부의 광고비는 중복 차감하지 않습니다.</p>}
      <p className="panel-note">Wing 판매일 매출에서 원가(연결된 출고 또는 원가 이력), 부가세 포함 예상 수수료·물류비·포장비를 한 번씩 뺍니다. 광고는 PC 직접 입력, 광고센터, 상세 보고서, 보관값 순입니다. 부가세는 원본 표시액을 유지합니다. 고정비와 반품 추가비는 제외합니다.</p>
      <Link className="inline-link" href="/costs">원가와 판매비용 확인</Link>
    </section>
    <Compare incomplete={incomplete} key={month} month={month} orders={orders} sales={sales}/>
    <section className="panel"><h2>날짜별 차이와 거래</h2>
      {daily.map(d=><details key={d.date}>
        <summary>{d.date.slice(5)} · {d.parts.map(p=>channelNames[p.channel]+" "+money(p.diff)).join(" / ")}</summary>
        <p>광고 {money(d.ads)} ({d.adSource}) · 차감 후 {money(d.afterAds)}</p>
        {d.adDifference!=null && <p>광고센터 − 상세 보고서 {money(d.adDifference)}</p>}
        {input.pcUpdated ? <p>보완은 PC 장부에서 해 주세요.</p> : <Link className="inline-link" href={"/daily?month="+month+"&day="+d.date+"#daily-upload"}>Wing·광고 자료 보완</Link>}
        {d.parts.map(p=><section key={p.channel}>
          <h3>{channelNames[p.channel]} · Wing {money(p.revenue)}</h3>
          {p.lines.map(l=><details key={l.id}>
            <summary>옵션 {l.id} · {money(l.diff)} {l.reasons.join(" · ")}</summary>
            <p>Wing {money(l.amount)} ({l.wingQty ?? "—"}개) / 주문 {money(l.net)} ({l.qty}개)</p>
            {l.matches.map(o=><p key={o.order_id}>주문 {o.order_id} · {o.qty}개 {won(o.amt)} − 완료 {o.take}개 {won(o.deduction)} {o.receipts.join(", ")}</p>)}
            {l.wingQty!==undefined && <p>원가 {money(l.cost)} · 수수료 {money(l.costs.fee)} · 물류 {money(l.costs.logistics)} · 포장 {money(l.costs.packing)} · 잠정 마진 {money(l.margin)}</p>}
          </details>)}
        </section>)}
      </details>)}
    </section>
    <section className="panel" id="settlement-lines"><h2>매출 인식일별 정산 · {settlements.length}줄</h2>
      <p className="panel-note">API 정산 대상액입니다. 수수료가 이미 빠져 있어요. 환불과 배송비를 포함하며 실제 입금액과는 다릅니다. 환불 원가 환입은 재입고를 뜻하지 않아요.</p>
      {!settlements.length && <p>정산 자료 없음</p>}
      {[...settlements].sort((a,b)=>Number(Boolean(b.reason))-Number(Boolean(a.reason))).map(s=><details key={s.sale_key}><summary>{s.day} · {s.channel?channelNames[s.channel]:"미분류"} · {won(s.settlement_amount)} {s.reason}</summary>
        <p>주문 {s.order_id} · 옵션 {s.vendor_item_id} · 결제 {s.sale_date ?? "미확인"}</p>
        <p>장부 줄 {s.sale_key} · 수량 {s.qty} · 수수료 {money(s.service_fee ?? null)} · 원가 {money(s.cost)}</p>
      </details>)}
    </section>
  </main>;
}
