"use client";

import { useState } from "react";
import { compareEntries, type Entry } from "@/lib/compare";
import { won } from "@/lib/format";

export default function Compare({orders,sales,month}:{orders:Entry[];sales:Entry[];month:string}) {
  const [result,setResult] = useState<string[]>([]);
  return <details className="panel">
    <summary>Wing 거래별 원본과 한 줄씩 대조</summary>
    <p className="panel-note">선택한 달 전체를 제목 없이 엑셀에서 복사하세요. 날짜(YYYY-MM-DD), 판매자배송 또는 로켓그로스 또는 미분류, 주문번호, 옵션번호(배송비는 DELIVERY), 원 단위 정수 순서입니다. 고객 정보는 제외하세요. 이 브라우저에서만 계산하며 저장하지 않아요.</p>
    <form onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      try {
        const {differences,absolute}=compareEntries(data.get("kind")==="sales"?sales:orders,String(data.get("data")),month);
        setResult(["불일치 "+differences.length+"줄 · 양쪽 미매칭 금액 절댓값 합 "+won(absolute),...differences]);
      } catch(error) {setResult([(error as Error).message]);}
    }} onChange={()=>setResult([])}>
      <select name="kind" aria-label="거래 기준">
        <option value="orders">주문일 · 주문과 옵션별 순액 한 줄</option>
        <option value="sales">인식일 · 정산액 한 줄씩 (환불 음수)</option>
      </select>
      <textarea required name="data" rows={4} aria-label="대조할 거래" placeholder="탭으로 구분된 다섯 열" />
      <button className="secondary-button">거래 대조</button>
    </form>
    <div aria-live="polite">{result.map((line,i)=><p key={i}>{line}</p>)}</div>
  </details>;
}
