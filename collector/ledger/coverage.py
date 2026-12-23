"""각 API가 끝까지 응답한 구간과 아직 재조회해야 하는 구간. 양 끝 날짜를 포함한다."""
from datetime import date, timedelta

DAY = timedelta(days=1)


def merge(ranges):
    result = []
    for start, end in sorted(ranges):
        if result and date.fromisoformat(start) <= date.fromisoformat(result[-1][1]) + DAY:
            result[-1][1] = max(end, result[-1][1])
        else:
            result.append([start, end])
    return result


def record(sections, name, start, end, stamp, ok, replay):
    if end < start:
        return
    item = sections.setdefault(name, {})
    a, b = start.isoformat(), end.isoformat()
    item.update(attempt=[a, b], status="success" if ok else "failed")
    failed = item.get("failed", [])
    if not ok:
        item["failed"] = merge(failed + [[a, b]])
        return
    # settled: 하루가 끝난 뒤에 조회한 날짜. 오늘처럼 아직 주문이 더 들어올 날은 넣지 않는다.
    before = item.get("coverage", [])
    settled = item.get("settled")
    if settled is None:   # 예전 버전의 기록. 마지막 날은 하루 중간에 조회했을 수 있어 뺀다
        last = before[-1][1] if before else ""
        settled = [[x, min(y, (date.fromisoformat(last) - DAY).isoformat())] for x, y in before]
    full = min(b, (date.fromisoformat(stamp[:10]) - DAY).isoformat())
    item["settled"] = merge([r for r in settled + [[a, full]] if r[0] <= r[1]])
    item["coverage"] = merge(before + [[a, b]])
    item["through"] = item["coverage"][-1][1]
    item["lastSuccess"] = stamp
    if not replay:
        item["cursor"] = b
    item["failed"] = []
    for left, right in failed:
        if left < a:
            item["failed"].append([left, min(right, (start - DAY).isoformat())])
        if right > b:
            item["failed"].append([max(left, (end + DAY).isoformat()), right])
