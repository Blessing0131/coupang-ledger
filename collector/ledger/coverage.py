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
    item["coverage"] = merge(item.get("coverage", []) + [[a, b]])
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
