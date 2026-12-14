import Link from "next/link";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { signOut } from "@/app/actions";
import { getSnapshot, supabaseEnabled } from "@/lib/data";
import { demoMode } from "@/lib/demo";
import { dayLabel, daysUntil, kstDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

const STATUS_TEXT: Record<string, string> = {
  success: "성공",
  partial: "일부 실패",
  failed: "실패",
  interrupted: "중간에 멈춤",
  running: "진행 중",
};

export default async function StatusPage() {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;

  const demo = demoMode();
  const labels: Record<string,string> = {orders:"판매자배송 주문",rocket_growth_orders:"로켓그로스 주문",
    claims:"반품",cancels:"즉시취소",sales:"매출 인식",payouts:"지급 (인식월)"};
  const sections = snapshot.runs.find(r=>r.sections)?.sections;
  const keyDays = snapshot.keyExpiresOn ? daysUntil(snapshot.keyExpiresOn, snapshot.today) : null;

  return (
    <main>
      <PageHeader snapshot={snapshot} title="수집 상태" />

      <section className="panel">
        <h2>연결</h2>
        <dl className="facts">
          <div>
            <dt>데이터</dt>
            <dd>{demo ? "개발자 검토용 가짜 데이터" : snapshot.mode === "mock" ? "연습용 가짜 데이터" : "실제 쿠팡"}</dd>
          </div>
          <div>
            <dt>저장 위치</dt>
            <dd>{demo ? "개발자 검토용 가짜 장부 (이 PC 메모리)" : supabaseEnabled() ? "Supabase" : "이 PC의 파일"}</dd>
          </div>
          <div>
            <dt>마지막 성공</dt>
            <dd>{snapshot.lastSync ? kstDateTime(snapshot.lastSync) : "없음"}</dd>
          </div>
          <div>
            <dt>API 키 만료</dt>
            <dd className={keyDays !== null && keyDays <= 14 ? "warn" : undefined}>
              {snapshot.keyExpiresOn
                ? `${dayLabel(snapshot.keyExpiresOn)} (${keyDays}일 남음)`
                : "발급일 미입력"}
            </dd>
          </div>
        </dl>
      </section>

      <section className="panel">
        <h2>항목별 조회 기간</h2>
        <p className="panel-note">목록 끝까지 조회한 기간입니다. 빈 응답도 포함하며 거래 누락 여부는 Wing에서 대조해 주세요.</p>
        {Object.entries(labels).map(([key,label])=>{
          const item=sections?.[key];
          return <div className="coverage" key={key}>
            <strong>{label} · {item?STATUS_TEXT[item.status]:"기록 없음"}</strong>
            {item && <>
              <p>마지막 성공 {item.lastSuccess?kstDateTime(item.lastSuccess):"없음"}</p>
              {item.coverage?.map(([a,b])=><p key={a}>조회 {a} ~ {b}</p>)}
              {item.failed.map(([a,b])=><p className="warn" key={a}>재수집 필요 {a} ~ {b}</p>)}
            </>}
          </div>;
        })}
        <p className="panel-note">PC 상태 창에서 ‘기간 지정 다시 가져오기’를 누르세요. 매출은 어제까지, 지급은 월 단위입니다. 조회가 거부되는 기간은 Wing 파일과 월 마감 거래 대조로 보완하세요.</p>
        <Link className="inline-link" href="/lab/closing">월 마감 대조 열기</Link>
      </section>
      <section className="panel">
        <h2>최근 수집</h2>
        <ul className="runs">
          {snapshot.runs.map((run) => (
            <li key={run.startedAt + run.status} className={`run run-${run.status}`}>
              <span className="run-time">{kstDateTime(run.startedAt)}</span>
              <span className="run-status">{STATUS_TEXT[run.status] ?? run.status}</span>
              {(run.upload || run.replay) && <span className="run-error">
                {run.replay && "기간 재수집 · "}{run.upload==="failed"?"웹 업로드 실패":run.upload==="success"?"웹 업로드 성공":run.upload==="pending"?"웹 업로드 확인 중":"전송 기록 없음"}
              </span>}
              {run.error && <span className="run-error">{run.error}</span>}
            </li>
          ))}
        </ul>
      </section>
      {supabaseEnabled() && !demo && (
        <form action={signOut}>
          <button type="submit" className="secondary-button">
            로그아웃
          </button>
        </form>
      )}
      <p className="footnote">
        수집은 판매자 PC가 켜져 있을 때만 돌아요. PC를 며칠 꺼 두어도 다시 켜면 최근 14일을 다시 가져와 따라잡아요.
      </p>
      <p className="footnote">
        <Link href="/lab" className="inline-link">개발 중 메뉴</Link> (정산·지급 화면)
      </p>
      {demo && (
        <p className="footnote">
          <Link href="/lab/dev" className="inline-link">개발자 검토</Link> (가짜 데이터 안내·샘플 파일·처음으로)
        </p>
      )}
    </main>
  );
}
