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
  failed: "실패",
  interrupted: "중간에 멈춤",
  running: "진행 중",
};

export default async function StatusPage() {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;

  const demo = demoMode();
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
        <h2>최근 수집</h2>
        <ul className="runs">
          {snapshot.runs.map((run) => (
            <li key={run.startedAt + run.status} className={`run run-${run.status}`}>
              <span className="run-time">{kstDateTime(run.startedAt)}</span>
              <span className="run-status">{STATUS_TEXT[run.status] ?? run.status}</span>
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
