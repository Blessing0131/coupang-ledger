import Link from "next/link";
import type { ReactNode } from "react";
import { demoMode, demoRuntime } from "@/lib/demo";
import { dayLabel, kstDateTime } from "@/lib/format";
import { resetDemoData } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "개발자 검토 · 쿠팡 장부" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const sample = (kind: string, day?: string) => `/lab/dev/samples?kind=${kind}${day ? `&day=${day}` : ""}`;

function Step({ title, children, links }: { title: string; children: ReactNode; links?: [string, string][] }) {
  return (
    <li className="panel">
      <label><input type="checkbox" /> {title}</label>
      {children}
      {links && <div className="dev-links">{links.map(([href, text]) => <a key={href} href={href}>{text}</a>)}</div>}
    </li>
  );
}

/** 개발자가 쿠팡 키·Supabase 없이 가짜 데이터로 모든 화면과 업로드를 확인하는 안내. 운영에서는 짧은 안내만. */
export default async function DevReviewPage({ searchParams }: Props) {
  const header = <header className="page-header"><div className="header-row"><h1>개발자 검토</h1></div></header>;
  if (!demoMode()) {
    return (
      <main>
        {header}
        <section className="panel">
          <p>개발자가 쿠팡 키 없이 가짜 데이터로 화면을 확인하는 기능이에요. 개발자 PC에서 <code>cd web</code> 다음 <code>npm run demo</code>로 켜요.</p>
          <p className="panel-note">지금 보고 있는 장부는 실제 장부라서 이 화면에서 할 일은 없어요.</p>
        </section>
      </main>
    );
  }

  const { today, createdAt, sqlFiles, plan } = await (await demoRuntime()).demoStatus();
  const reset = (await searchParams).reset === "1";
  const [missingWing] = plan.missingWingDays;

  return (
    <main>
      {header}
      {reset && <p className="mock-note" role="status">가짜 데이터를 처음 상태로 되돌렸어요.</p>}
      <section className="panel">
        <h2>무엇이 가짜인가요</h2>
        <ul className="costs-help">
          <li>쿠팡 주문·취소·매출내역·지급·로켓그로스 주문과 재고는 PC 수집기가 Supabase에 올리는 것과 같은 모양의 <strong>가짜 자료</strong>예요(오늘 기준 90일).</li>
          <li>장부 서버(Supabase) 대신 이 PC 메모리 안의 데이터베이스에 <strong>실제 SQL 파일</strong>을 설치했어요. 권한·로그인 규칙도 실제와 같아요.</li>
          <li>로그인 없이 데모 사용자로 들어와 있어요. 입력·업로드한 내용은 서버를 끄면 사라져요.</li>
          <li>쿠팡과 Supabase에는 아무것도 보내지 않아요.</li>
        </ul>
        <dl className="dev-facts">
          <div>기준일: {dayLabel(today)} · 만든 시각: {kstDateTime(createdAt)}</div>
          <div>설치한 SQL: {sqlFiles.map((f) => <code key={f}>{f}</code>).reduce<ReactNode[]>((all, f, i) => (i ? [...all, " ", f] : [f]), [])}</div>
          <div>비워 둔 자료: Wing 파일 {plan.missingWingDays.map(dayLabel).join(", ")} · 로켓그로스 파일 {dayLabel(plan.sellerOnlyDay)} · 광고비 {plan.missingAdDays.map(dayLabel).join(", ")}</div>
        </dl>
      </section>

      <h2>확인할 흐름</h2>
      <ol className="dev-checklist">
        <Step title="Wing 판매 파일 올리기 → 달력 갱신·잠정 해제" links={[
          ...plan.missingWingDays.map((day) => [sample("wing_products", day), `전체 ${dayLabel(day)}`] as [string, string]),
          [sample("wing_seller", missingWing), `판매자배송만 ${dayLabel(missingWing)}`],
          [sample("wing_growth", missingWing), `로켓그로스만 ${dayLabel(missingWing)}`],
          [sample("wing_growth", plan.sellerOnlyDay), `로켓그로스만 ${dayLabel(plan.sellerOnlyDay)}`],
          ["/daily#daily-upload", "일별 장부에서 올리기"],
        ]}>
          <ol>
            <li>파일을 내려받고 일별 장부 아래 <strong>Wing 매출·광고센터 자료 올리기</strong>를 펼쳐요.</li>
            <li>자료 종류를 파일에 맞게 고르고, <strong>조회일</strong>에 파일 이름의 날짜를 넣어요(Wing 파일에는 날짜 열이 없어요).</li>
            <li>그날 달력 금액이 Wing 기준으로 바뀌고 ‘잠정’ 표시가 사라지는지, ‘Wing 판매 파일이 없는 날’ 알림이 줄어드는지 봐요.</li>
            <li>{dayLabel(plan.sellerOnlyDay)}은 판매자배송 파일만 있어요. 로켓그로스만 파일을 올리면 ‘로켓그로스 자료 대기’가 사라져야 해요.</li>
          </ol>
        </Step>
        <Step title="광고비 올리기 → 광고비 알림 사라짐" links={[[sample("ads_report"), "매출성장 광고 보고서 엑셀 (일별, 정식 형식)"],
          [sample("ads_daily"), "광고비 CSV (간단형, 최근 14일)"], ["/daily#daily-upload", "일별 장부에서 올리기"]]}>
          <ol>
            <li>자료 종류 <strong>광고센터 광고비 (일별 광고 보고서 또는 화면 CSV)</strong>를 고르고 <strong>정식 광고 보고서</strong>(날짜 YYYYMMDD, 캠페인 ID, 광고집행 옵션ID, 광고비 등 44열)를 올려요. 장부가 그대로 받아요.</li>
            <li>달력의 광고비·쿠팡 광고비 뺀 마진이 채워지고 ‘광고비 자료가 없는 날’ 알림이 사라지는지 봐요.</li>
            <li>날짜를 눌러 상품 줄에 그날 광고비(참고)가, 상품별 손익에 광고비·광고 수익률이 나오는지 봐요. 보고서에 없는 금액은 ‘상품을 알 수 없는 광고비(합계에 포함)’로 남아요.</li>
            <li>간단형 CSV도 받아요. 이때는 상품별 광고비가 없어 그날 광고비 전부가 ‘상품을 알 수 없는 광고비’예요.</li>
          </ol>
        </Step>
        <Step title="판매비용 입력 → 알림 사라짐" links={[["/costs", "판매비용"], ["/daily", "일별 장부 알림"]]}>
          <p className="panel-note">극세사 욕실 발매트, 거치대 반품 재판매 상·중, 텀블러 반품 재판매 상의 판매비용이 비어 있어요. 개당 배송·물류비를 넣으면 ‘판매비용이 없는 옵션’ 알림에서 빠져요(알림을 누르면 그 옵션 카드로 바로 가요). 수납 바구니 L은 수수료율 기간이 바뀐 옵션이에요.
            반품 재판매 옵션은 재고에 등급 없이 연결돼 있어 ‘반품 재판매 등급 미지정’으로 보여요. ‘재고에서 등급 정하기’로 등급을 고르면 사라져요.
            붙여넣기 일괄 입력에 몇 줄을 붙여 넣어 휴대폰 폭에서 확인표가 카드로 보이는지도 봐요.</p>
        </Step>
        <Step title="원가 입력" links={[["/costs", "판매비용(원가)"]]}>
          <p className="panel-note">극세사 욕실 발매트에 개당 원가가 없어요. 넣으면 ‘원가가 없는 옵션’ 알림이 사라져요.</p>
        </Step>
        <Step title="매입 확정·환율" links={[["/purchases", "매입·환율"], ["/inventory", "재고"]]}>
          <p className="panel-note">5일 전 매입 1건이 2차 결제 대기예요. 운임·기타 입고비를 넣고 확정하면 ‘원가 확정을 기다리는 매입’ 알림이 사라져요.
            남해운송 주간 환율은 지난 8주만 있고 이번 주가 비어 있어 ‘남해운송 주간 환율(재매입 예상 원가용)’ 알림이 보여요(최근 60일 안에 주간 환율을 넣은 사용자에게만 보여요).
            일별 환율에서 오늘 환율을 메모와 함께 직접 넣으면 목록에 메모가 보여요. 재고 화면에서는 탁상시계 화이트의 판매 출고 연결을 확인해요.</p>
        </Step>
        <Step title="남해운송 주문 → 매입·재고" links={[["/purchases#namhae", "남해운송 주문으로 매입 만들기"],
          [sample("namhae_excel"), "남해운송 주문 엑셀 (추정 형식)"], ["/inventory#namhae-moves", "남해운송 상태로 옮기기 제안"], ["/daily", "일별 장부 알림"]]}>
          <ol>
            <li>알림에 ‘매입으로 만들지 않은 남해운송 주문 2건’, ‘재고 상품과 연결 안 된 남해운송 상품 2개’, ‘남해운송 상태에 맞춰 옮길 재고 2건’이 보여요.</li>
            <li>매입·환율 → 남해운송 주문으로 매입 만들기에서 <strong>NH26120015</strong>(수량·단가 있음)를 골라요. 시계는 재고 상품이 이미 골라져 있고 수량·단가에 ‘남해운송 자료’ 표시가 있어요. 텀블러(새 공장)는 재고 상품을 고르고 ‘다음에도 이 상품으로 연결’을 켠 채 저장해요.</li>
            <li><strong>NH26120021</strong>은 수량·단가가 없어 ‘남해운송 자료에 없어서 직접 입력’으로 보여요. 직접 넣거나, 엑셀 샘플을 내려받아 ‘남해운송 엑셀에서’로 올리면 채워져요(수취인·연락처·주소·통관번호 칸은 ‘개인정보라 읽지 않은 칸’으로만 보여야 해요). 매입 내역의 수량·단가 옆에 출처(남해운송 자료·엑셀·직접 입력)가 보여요.</li>
            <li>재고 → 남해운송 상태로 옮기기 제안에서 ‘중국 창고 → 운송 중(으)로 옮길까요? (남해 상태: 출고완료)’를 눌러 시계 위치가 바뀌고 알림 숫자가 줄어드는지 봐요. 아래 ‘남해운송 상태 → 재고 위치’ 규칙은 ‘추정’ 표시가 있고 고칠 수 있어요.</li>
            <li>남해운송 자료 칸 이름은 아직 추정이에요. 실제 자료를 받으면 docs/reference/namhae-api.md ‘파일을 받으면 할 일’대로 고쳐요.</li>
          </ol>
        </Step>
        <Step title="월 손익·상품별 손익·매달 나가는 돈" links={[["/monthly", "월 손익"], ["/products", "상품별 손익"], ["/expenses#recurring", "비용 입력"], ["/more", "더보기"]]}>
          <ol>
            <li>월 손익 영수증이 매출 → 수수료 → 배송·물류비·포장비 → 매입원가 → 판매 마진 → 쿠팡 광고비 → 외부 광고비 → 고정지출 → 순수익 순서인지, ‘원가·비용 입력 필요’ 매출이 따로 빠지는지 봐요.</li>
            <li>이번 달 ‘쿠팡 광고비(직접 입력)’ 80,000원은 광고센터 광고비가 있는 달이라 줄이 그어져야 해요. 지난달 자동차 보험은 매달 항목 대신 직접 넣은 131,500원이 쓰여요.</li>
            <li>비용 입력의 매달 나가는 돈에서 금액을 고치거나 ‘이 달까지만’을 누르면 월 손익이 바로 바뀌어요. 엑셀로 내려받기도 눌러 봐요.</li>
          </ol>
        </Step>
        <Step title="로켓그로스 정산 리포트 올리기 → 판매비용 추천값" links={[[sample("rg_fee"), "판매 수수료 리포트 (CATEGORY_TR)"],
          [sample("rg_logistics"), "입출고비/배송비 리포트 (WAREHOUSING_SHIPPING)"], ["/lab/rg-settlement", "정산 리포트 화면"]]}>
          <ol>
            <li>두 파일을 내려받아 개발 중 메뉴의 <strong>로켓그로스 정산 리포트</strong> 화면에서 하나씩 올려요(종류는 자동으로 알아내요).</li>
            <li>‘올린 파일’에 두 파일이 저장 줄 수와 함께 보이고, 옵션별 실제 수수료율(가짜 10.8%)과 개당 입출고비+배송비(거치대 2,650원·텀블러 3,100원, 부가세 별도)가 보여야 해요.</li>
            <li>‘판매비용에 쓸 수 있는 값’에 판매비용이 비어 있는 반품 재판매 옵션(거치대 상·중, 텀블러 상)도 나오는지 봐요. 같은 파일을 다시 올려도 두 번 들어가지 않아요.</li>
          </ol>
        </Step>
        <Step title="수집 상태" links={[["/status", "수집 상태"]]}>
          <p className="panel-note">데이터가 ‘개발자 검토용 가짜 데이터’로 나오고, API 키가 10일 뒤 만료로, 최근 수집 중 한 번은 실패로 보여요.</p>
        </Step>
        <Step title="정산 화면 (개발 중)" links={[["/lab/settlement", "정산 요약"], ["/lab/products", "상품별 이익"], ["/lab/payouts", "지급"], ["/expenses", "비용 입력"]]}>
          <p className="panel-note">판매자배송 매출내역·지급만 있어요(쿠팡 매출내역에는 로켓그로스 판매가 들어오지 않는다고 알려져 있어요).</p>
        </Step>
      </ol>

      <section className="panel">
        <h2>처음으로</h2>
        <p className="panel-note">입력·업로드한 내용을 지우고 가짜 데이터를 처음 상태로 되돌려요. 기준일도 오늘로 다시 맞춰요.</p>
        <form action={resetDemoData}>
          <button type="submit" className="secondary-button">데모 데이터 처음으로</button>
        </form>
      </section>
      <p className="footnote">수집기 쪽은 <code>cd collector</code> 다음 <code>python -m ledger run --mock</code>으로 가짜 쿠팡(로켓그로스 포함)을 돌려 볼 수 있어요. <Link href="/lab" className="inline-link">개발 중 메뉴</Link></p>
    </main>
  );
}
