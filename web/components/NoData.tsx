export default function NoData() {
  return (
    <main className="no-data">
      <h1>장부 데이터가 아직 없어요</h1>
      <p>수집기를 한 번 실행하면 이 화면에 숫자가 채워져요.</p>
      <pre>
        {`cd collector
python -m ledger run --mock
python -m ledger demo-costs
python -m ledger export`}
      </pre>
      <p className="hint">
        수집기는 <code>web/data/snapshot.json</code> 파일을 만들어요. 위치를 바꿨다면 <code>LEDGER_SNAPSHOT_PATH</code>로
        알려 주세요.
      </p>
    </main>
  );
}
