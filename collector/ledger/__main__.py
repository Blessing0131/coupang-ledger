"""명령줄 사용법 (collector 폴더에서):

  python -m ledger run --mock            가짜 데이터로 수집
  python -m ledger run                   .env 설정대로 수집 (LEDGER_MODE)
  python -m ledger report [--month 2026-11]
  python -m ledger set-cost 70010001 7200 [--from 2026-11-01]
  python -m ledger demo-costs            가짜 데이터용 원가 입력(일부 상품은 일부러 비워 둠)
  python -m ledger export                장부 화면용 데이터 내보내기(run 할 때도 자동)
  python -m ledger runs                  최근 수집 이력
  python -m ledger supabase-check        Supabase 연결 확인
  python -m ledger diagnose                      첫 실제 연결 진단(판매자 PC에서)
  python -m ledger namhae-inspect --file 응답.json   (개발자) 남해운송 응답의 칸 점검, 개인정보는 가림
  python -m ledger namhae-inspect --order 주문번호   (개발자) 저장한 남해운송 키로 한 건 조회해서 점검
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

from .alerts import Notifier
from .config import load_config
from .coupang_client import CoupangClient, CoupangError
from .export import write_snapshot
from .jobs import make_client, run_collection, supabase
from .mock_coupang import MockCoupangClient
from .report import build_summary, format_summary
from .runlock import AlreadyRunning, RunLock, redirect_output_to_log
from .tools import check_supabase_tables
from .store import Store
from .timeutil import now_kst, today_kst


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(prog="ledger", description="쿠팡 판매 장부 수집기")
    parser.add_argument("--env", default=".env", help=".env 파일 경로")
    parser.add_argument("--log-file", help="출력을 이 파일에 덧붙인다(자동 실행용)")
    sub = parser.add_subparsers(dest="command", required=True)

    p_run = sub.add_parser("run", help="최근 기간을 수집한다")
    p_run.add_argument("--mock", action="store_true", help="가짜 데이터로 실행")
    p_run.add_argument("--from", dest="start", help="다시 가져올 시작일 YYYY-MM-DD")
    p_run.add_argument("--to", dest="end", help="다시 가져올 종료일 YYYY-MM-DD")
    p_run.add_argument("--today", help="(가짜 데이터용) 기준일 YYYY-MM-DD")

    p_report = sub.add_parser("report", help="월 요약")
    p_report.add_argument("--month", help="YYYY-MM, 기본은 이번 달")
    p_report.add_argument("--today", help="(가짜 데이터용) 기준일 YYYY-MM-DD")

    p_cost = sub.add_parser("set-cost", help="상품 원가 입력")
    p_cost.add_argument("vendor_item_id")
    p_cost.add_argument("unit_cost", type=int)
    p_cost.add_argument("--from", dest="effective_from", default="2000-01-01")

    p_export = sub.add_parser("export", help="장부 화면용 데이터(snapshot.json) 내보내기")
    p_export.add_argument("--today", help="(가짜 데이터용) 기준일 YYYY-MM-DD")

    p_raw = sub.add_parser("export-raw", help="(개발용) 원본 표를 JSON으로 저장")
    p_raw.add_argument("--out", default="raw.json")

    sub.add_parser("demo-costs", help="가짜 데이터용 원가 입력")
    sub.add_parser("runs", help="최근 수집 이력")
    sub.add_parser("supabase-check", help="Supabase 연결과 표 확인")

    p_diag = sub.add_parser("diagnose", help="첫 실제 연결 진단")
    p_diag.add_argument("--out", default="diagnostics")

    p_nh = sub.add_parser("namhae-inspect", help="(개발자) 남해운송 응답 칸 점검")
    source = p_nh.add_mutually_exclusive_group(required=True)
    source.add_argument("--file", help="사용자가 보낸 남해운송 응답 JSON 파일(개인정보 지운 것)")
    source.add_argument("--order", help="저장한 남해운송 아이디·API 키로 이 주문번호를 조회")
    p_nh.add_argument("--doc", help="새로 쓸 문서(기본 docs/reference/namhae-api.md)")
    p_nh.add_argument("--no-doc", action="store_true", help="문서를 고치지 않고 화면에만 보여 줌")

    args = parser.parse_args(argv)
    if args.log_file:
        redirect_output_to_log(args.log_file)
    config = load_config(args.env)
    if args.command == "namhae-inspect":
        return _namhae_inspect(args, config)
    if args.command == "run":
        try:
            with RunLock(Path(config.db_path).with_name("ledger.lock")):
                return _main(args, config)
        except AlreadyRunning as exc:
            print(exc)
            return 0
    return _main(args, config)


def _main(args, config) -> int:
    today = date.fromisoformat(args.today) if getattr(args, "today", None) else today_kst()
    store = Store(config.db_path)

    try:
        if args.command == "run":
            try:
                client, mode = make_client(config, force_mock=args.mock, today=today)
            except CoupangError as exc:
                print(f"실행할 수 없습니다: {exc}", file=sys.stderr)
                return 2
            store.close()
            try:
                period = (date.fromisoformat(args.start or ""), date.fromisoformat(args.end or "")) if args.start or args.end else None
                if period and not period[0] <= period[1] <= today:
                    raise ValueError
            except ValueError:
                print("--from, --to 모두 오늘까지 순서대로 입력해 주세요 (YYYY-MM-DD).", file=sys.stderr)
                return 2
            result = run_collection(config, Notifier(config), client=client, mode=mode, today=today, period=period)
            store = Store(config.db_path)
            if result.upload == "failed":
                print("웹 업로드 실패 · 다음 수집 때 다시 올립니다.")
                return 1
            if result.status == "partial":
                print(f"일부 수집 실패 · {result.error}")
                return 1
            if result.status == "success":
                c = result.counts
                print(f"수집 완료({mode}): 주문 {c['orders']}줄, 취소·반품 {c['claims']}줄, "
                      f"매출 {c['sales']}줄, 지급 {c['payouts']}줄")
                return 0
            return 1

        if args.command == "export":
            last = store.recent_runs(1)
            mode = last[0]["mode"] if last else "mock"
            path = write_snapshot(store, today, mode, Path(config.snapshot_path), config.key_issued_at)
            print(f"화면용 데이터: {path}")
            return 0

        if args.command == "export-raw":
            tables = ("orders", "claims", "sales", "payouts", "product_costs", "inventory_sale_costs", "expenses", "sync_runs")
            raw = {t: [dict(r) for r in store.conn.execute(f"SELECT * FROM {t}")] for t in tables}
            Path(args.out).write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            print(f"원본 표 저장: {args.out}")
            return 0

        if args.command == "report":
            month = args.month or f"{today:%Y-%m}"
            print(format_summary(build_summary(store, month, today)))
            return 0

        if args.command == "set-cost":
            store.set_cost(args.vendor_item_id, args.unit_cost, args.effective_from, now_kst().isoformat())
            print(f"원가 저장: {args.vendor_item_id} = {args.unit_cost:,}원 ({args.effective_from}부터)")
            if config.supabase_configured:
                supabase(config).upsert("product_costs", [{
                    "vendor_item_id": args.vendor_item_id, "unit_cost": args.unit_cost,
                    "effective_from": args.effective_from}], "vendor_item_id,effective_from")
                print("Supabase에도 저장했습니다.")
            return 0

        if args.command == "supabase-check":
            if not config.supabase_configured:
                print("SUPABASE_URL 과 SUPABASE_SECRET_KEY 가 .env 에 없습니다.", file=sys.stderr)
                return 2
            ok, lines = check_supabase_tables(supabase(config))
            print("\n".join(lines))
            return 0 if ok else 1

        if args.command == "demo-costs":
            costs = MockCoupangClient.demo_costs()
            skipped = sorted(costs)[-2:]   # 원가 미입력 표시를 보여주려고 2개는 비워 둔다
            for vid, cost in costs.items():
                if vid not in skipped:
                    store.set_cost(vid, cost, "2000-01-01", now_kst().isoformat())
            print(f"가짜 원가 {len(costs) - len(skipped)}개 입력, {len(skipped)}개는 일부러 비워 둠")
            return 0

        if args.command == "runs":
            for row in store.recent_runs():
                print(f"{row['started_at']}  {row['mode']:<4}  {row['status']:<11}  "
                      f"{row['counts_json'] or ''} {row['error'] or ''}")
            return 0

        if args.command == "diagnose":
            from .diagnose import run_diagnose
            try:
                client = CoupangClient(config.vendor_id, config.access_key, config.secret_key)
            except CoupangError as exc:
                print(f"실행할 수 없습니다: {exc}", file=sys.stderr)
                return 2
            for path in run_diagnose(client, today, Path(args.out)):
                print(f"저장: {path}")
            print("구매자 정보는 지워졌습니다. 이 폴더의 파일만 개발자에게 보내 주세요.")
            return 0
    finally:
        store.close()
    return 0


def _namhae_inspect(args, config) -> int:
    """응답 원문은 저장하지 않고, 가린 결과만 출력하고 문서에 적는다."""
    from .namhae_client import NamhaeClient, NamhaeError
    from .namhae_inspect import DEFAULT_DOC, run_inspect
    if args.file:
        try:
            data = json.loads(Path(args.file).read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as exc:
            print(f"파일을 읽지 못했어요: {exc}", file=sys.stderr)
            return 2
        source = "사용자가 보낸 응답 파일"
    else:
        try:
            data = NamhaeClient(config.namhae_member_id, config.namhae_api_key).fetch_raw(args.order)
        except NamhaeError as exc:
            print(f"조회하지 못했어요: {exc}", file=sys.stderr)
            return 2
        source = "실시간 조회(EX_301)"
    doc = None if args.no_doc else Path(args.doc) if args.doc else DEFAULT_DOC
    _, text = run_inspect(data, source, doc)
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
