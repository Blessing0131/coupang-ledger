import Link from "next/link";

export const dynamic = "force-dynamic";

const ITEMS = [
  { href: "/lab/settlement", title: "정산 요약", text: "쿠팡 정산액에서 원가와 비용을 뺀 달별 요약" },
  { href: "/lab/products", title: "상품별 이익 (정산 기준)", text: "정산이 확정된 상품별 수량·정산액·원가·이익" },
  { href: "/lab/payouts", title: "지급", text: "쿠팡 지급 예정과 완료 내역" },
  { href: "/lab/rg-settlement", title: "로켓그로스 정산 리포트", text: "Wing 정산 리포트 엑셀을 올려 옵션별 실제 수수료율과 개당 물류비 확인" },
  { href: "/expenses", title: "비용 입력", text: "광고비·택배비 등 비용 기록 (월 손익 화면이 생기면 그쪽으로 옮겨요)" },
  { href: "/lab/dev", title: "개발자 검토", text: "개발자가 쿠팡 키 없이 가짜 데이터로 모든 화면과 업로드를 확인하는 방법" },
];

/** 하단 메뉴에 없는 숨은 메뉴. 수집 상태 화면 맨 아래에서 들어온다. */
export default function LabPage() {
  return (
    <main>
      <header className="page-header">
        <div className="header-row"><h1>개발 중</h1></div>
      </header>
      <p className="lead">
        정산 자료는 계속 수집하지만, 화면은 아직 다듬는 중이라 메인 메뉴에서 뺐어요. 숫자를 확인할 때만 쓰세요.
      </p>
      <ul className="lab-list">
        {ITEMS.map((item) => (
          <li key={item.href} className="panel">
            <Link href={item.href} className="inline-link">{item.title}{item.href === "/lab/dev" ? "" : " (개발 중)"}</Link>
            <p className="panel-note">{item.text}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
