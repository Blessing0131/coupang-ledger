import Link from "next/link";
import type { Snapshot } from "@/lib/data";
import { ago, freshness, shortMonth } from "@/lib/format";

type Props = {
  snapshot: Snapshot;
  title: string;
  month?: string;
  basePath?: string;
};

/** 화면 제목, 달 바꾸기, 마지막 업데이트 시각 */
export default function PageHeader({ snapshot, title, month, basePath = "/" }: Props) {
  const now = new Date();
  const run = snapshot.runs[0];
  const issue = run?.upload==="failed" ? "업로드 실패" : run?.upload==="pending" ? "업로드 확인 중"
    : run?.status==="partial" ? "일부 수집 실패" : ["failed","interrupted"].includes(run?.status) ? "수집 실패" : null;
  const state = issue ? "old" : freshness(snapshot.lastSync, now);
  return (
    <header className="page-header">
      <div className="header-row">
        <h1>{title}</h1>
        <p className={`sync sync-${state}`}>
          <span className="dot" aria-hidden />
          {issue ? <Link href="/status">{issue}</Link> : snapshot.lastSync ? `${ago(snapshot.lastSync, now)} 전체 성공` : "전체 성공 기록 없음"}
        </p>
      </div>
      {snapshot.mode === "mock" && (
        <p className="mock-note">연습용 가짜 데이터예요. 실제 쿠팡과 연결하면 이 표시가 사라져요.</p>
      )}
      {month && (
        <nav className="months" aria-label="달 선택">
          {snapshot.months.map((m) => (
            <Link
              key={m}
              href={`${basePath}?month=${m}`}
              className={m === month ? "month active" : "month"}
              aria-current={m === month ? "true" : undefined}
            >
              {shortMonth(m)}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}
