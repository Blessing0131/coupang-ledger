"use client";

import { useState } from "react";
import { compareEntries, type Entry } from "@/lib/compare";
import { won } from "@/lib/format";

export default function Compare({orders,sales,month,incomplete}:{orders:Entry[];sales:Entry[];month:string;incomplete:boolean}) {
  const [result,setResult]=useState<ReturnType<typeof compareEntries>>();
  const [error,setError]=useState("");
  const [filter,setFilter]=useState("");
  const issues=result?.issues.filter(i=>!filter||i.channel===filter)??[];
  return <details className="panel" id="trade-review">
    <summary>Wing 거래별 원본과 한 줄씩 대조</summary>
    <p className="panel-note">선택한 달 전체를 제목 없이 엑셀에서 복사하세요. 날짜(YYYY-MM-DD), 판매자배송 또는 로켓그로스 또는 미분류, 주문번호, 옵션번호(배송비는 DELIVERY), 원 단위 정수 순서입니다. 고객 정보는 제외하세요. 브라우저에서만 계산하며 저장하지 않습니다.</p>
    <form onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      try {
        setResult(compareEntries(data.get("kind")==="sales"?sales:orders,String(data.get("data")),month));
        setFilter(""); setError("");
      }catch(error){setResult(undefined);setError((error as Error).message);}
    }} onChange={()=>{setResult(undefined);setError("");}}>
      <select name="kind" aria-label="거래 기준">
        <option value="orders">주문일 · 주문과 옵션별 순액 한 줄</option>
        <option value="sales">인식일 · 정산액 한 줄씩 (환불 음수)</option>
      </select>
      <textarea required name="data" rows={4} spellCheck={false} aria-label="대조할 거래" placeholder="탭으로 구분된 다섯 열" />
      <button className="secondary-button">거래 대조</button>
    </form>
    <div aria-live="polite">
      {error && <p className="warn">{error}</p>}
      {result && <>
        <p>Wing {won(result.wingTotal)} − 장부 {won(result.ledgerTotal)} = {won(result.delta)}</p>
        <p>일치 {result.matched}줄 · 미해결 {result.issues.length}묶음 · 확인 대상 {won(result.outstanding)}</p>
        {incomplete && <p className="warn">수집 범위가 불완전합니다. 붙여 넣은 범위만 비교했습니다.</p>}
        {result.issues.length>0 && <>
          <p className="panel-note">날짜·배송·주문·옵션이 같은 줄에서 같은 금액을 한 번씩 지웠습니다. 남은 줄이 여러 개면 양쪽의 절댓값을 합산합니다. 합계 차이가 0원이어도 원본 확인이 필요합니다.</p>
          <select aria-label="차이 배송 방식" value={filter} onChange={e=>setFilter(e.target.value)}>
            <option value="">전체 배송 방식</option>
            {["판매자배송","로켓그로스","미분류"].map(c=><option key={c}>{c}</option>)}
          </select>
          {issues.length===0 && <p>선택한 배송 방식의 차이가 없습니다.</p>}
          {issues.map((i,k)=><details key={filter+k}>
            <summary>{i.day} · {i.channel} · {i.reason} · {won(i.delta)}</summary>
            <p>주문 {i.order||"미확인"} · 옵션 {i.option}</p>
            <p>Wing {i.wing.map(won).join(", ")||"없음"}</p>
            <p>장부 {i.ledger.map(won).join(", ")||"없음"}</p>
            <p className="panel-note">결제·인식 날짜, 할인, 취소 및 환불 내역을 원본과 대조하세요.</p>
          </details>)}
        </>}
      </>}
    </div>
  </details>;
}
