# 다음 작업자를 위한 쿠팡 장부 인계

> 12월 14일 기록이다. **지금 이어서 할 일은 [HANDOFF-OFFICE.md](HANDOFF-OFFICE.md)를 본다.**

2026-12-14 기준. 목표는 휴대폰에서 오늘 실적과 누락을 빠르게 보고, 월말에는 Wing과 장부의 차이를 거래별로 설명하는 것이다.

> **2026-12-14 통합:** 이 작업은 PR #1만 들어간 `main`(4099344) 위에서 했고, 단계 1~7·마무리·남해운송 준비(`final-polish`, PR #2~#10)는 보지 못했다. 두 줄기를 `integrate-codex` 브랜치에서 합쳤다. 합치며 정한 것: 일별 첫 화면은 단계 2의 마진 달력 위에 오늘 요약 카드(쿠팡 광고비 뺀 마진 줄 추가, 화면 용어 표 문구)를 둔다. `loadDailyReports`는 `web/lib/supabase/daily.ts` 한 곳(광고 상세 보고서 종류 포함). 현재 재고처럼 장부 금액과 무관한 선택 부분(`growth_stock`)의 일시 오류는 기록만 하고 실행은 `success`로 둔다(그 밖의 부분 실패는 `partial`). 아침 요약은 `partial`일 때도 보내고 기간 재수집 때는 보내지 않는다. `claims.shipment_quantities`는 `schema.sql`에도 `alter table ... if not exists`로 넣었다.

## 여기서 시작

- 작업 브랜치 `codex/ledger-operations-20261214`, 구현 커밋 `6de2edfa86d293c9665a6a888ead20708a4268ff`, 검토 기준 `4099344a04038d124d7b07c3e7e7c9e0e8e1fe37`.
- 먼저 `git status -sb`, `git log -5 --oneline`, `git diff --stat 4099344a..HEAD`로 이후 변경을 확인한다. 브랜치가 이미 병합됐거나 다른 작업이 진행됐으면 현재 코드를 우선 확인한다.
- [저장소 작업 규칙](../AGENTS.md), [요구사항 8장](REQUIREMENTS.md), [로드맵](ROADMAP.md), [운영·검증 기록](OPERATIONS.md)을 읽는다. 재현값, 공식 명세 링크, 화면 캡처와 백업·복원 절차는 운영·검증 기록에 있다.
- 이번 작업은 **브랜치 푸시까지**다. 수집기 변경을 main에 병합하면 [Windows 릴리스 워크플로](../.github/workflows/build-exe.yml)가 실행된다. 운영 DB 접근·수정, 배포, main 병합은 이번 작업 범위에서 제외했다. 테스트는 가상 자료와 격리 DB로 진행한다. 키와 구매자 정보는 요청·출력·커밋하지 않는다.

## 수정한 경로와 유지할 동작

| 영역 | 구현 위치 | 회귀 기준 |
| --- | --- | --- |
| 순주문액 | collector/ledger의 normalize.py, report.py, export.py와 web/lib/ledger-core.ts의 netOrders | 완료 수량만 한 번 차감한다. 원 배송번호가 우선이다. 10,000원 두 묶음 중 하나 반품 시 10,000원. 일별 Wing 업로드 매출은 별도다. |
| 매출·환불 | collector/ledger/store.py의 _sale_slots와 sale_cost, web/lib/ledger-core.ts의 costedSales | 같은 날 4,000원과 6,500원 환불은 재조회 순서를 바꿔도 2건 −10,500원. 출고 연결 또는 원판매 원가로 환입하며 재입고는 별도다. |
| 월 마감 | web/lib/closing.ts, compare.ts, supabase/load.ts, web/app/lab/closing | 지난 3개월 중 한 달을 배송 방식별로 대조한다. 날짜·옵션별 차이와 거래 미매칭을 확인한다. 수수료·광고를 중복 차감하지 않는다. 필수 비용 누락 시 마진 미확정. |
| 수집과 복구 | collector/ledger의 runner.py, coverage.py, fetch.py, jobs.py, app.py, __main__.py와 web/app/status | app_state의 coverage:모드와 sync_runs.counts_json의 sections·replay·upload를 확인한다. partial, 과거 재수집, 전송 실패는 전체 성공 시각에서 제외한다. |
| 모바일 | web/app/daily, web/lib/attention.ts, web/components/PageHeader.tsx, web/app/globals.css | 오늘 요약은 0원·자료 없음·잠정·실패를 구분한다. 360×780 Chromium에서 가상 자료로 입력 폼까지 한 번 탭을 확인했다. |

## 다음 작업 순서

1. **환불 식별과 과거 손실 확인.** 공식 매출 명세에서 개별 환불 고유번호를 확인하지 못했다. `#review:N`은 로컬 보존용 표식이다. 응답 한 묶음의 동일한 줄은 개수만큼 보존하지만 서로 다른 실행에서 완전히 동일한 한 줄씩만 오면 재조회와 신규를 구별할 수 없다. 정정 전후 금액이 둘 다 남을 수도 있다. 비식별 표본이 확보되면 반복 조회·정정·부분 환불을 각각 테스트로 고정한다. 원천 재수집 없이 과거 덮어쓰기 복원을 주장하지 않는다.
2. **버전 전환과 복구 검증.** 발주서 v5와 반품 v6의 날짜 형식, KRW 금액, 배송번호, 페이지 경계를 비식별 표본으로 확인한다. 계정별 과거 조회 한계와 빈 응답을 구별한다. 업로드 완전 단절은 PC에 먼저 기록되므로 재연결 후 웹 이력까지 확인한다.
3. **마감 합격 판정.** 가상 2026년 11월 30일치 두 채널 차이는 각각 0원이다. 실자료는 미검증이다. 같은 조건의 Wing 상품별 자료와 주문·인식일 정산 자료를 구분하고 미분류, 원가·물류비 누락, 수량 차이, 서로 상쇄되는 금액을 확인한다. 거래 붙여넣기 비교는 브라우저에서만 동작한다. 실제 미설명 차이 0원은 증빙 대조 후 판정한다.
4. **운영 전 이전 순서.** 먼저 백업과 별도 복원 검증을 한다. 기존 Supabase에는 [claim_shipments.sql](../supabase/claim_shipments.sql)을 수집기 전환 전에 적용한다. SQLite는 구버전 최초 열기 시 백업 후 claims.shipment_quantities를 추가한다. 기존 NULL 행은 재수집 전까지 배송번호가 없다. 실제 서버에는 적용하지 않았다.
5. **실기 확인.** Windows 트레이의 자동·수동 수집과 기간 재수집, 실기기에서 누락별 2탭 이내 도달 여부를 확인한다. 판매자 관찰 없이 30초 목표 달성을 기록하지 않는다.

## 검증 재실행

저장소 루트에서 Python 3.12 가상환경에 pytest가 설치되고 web에서 npm ci가 끝난 상태를 전제로 한다. 운영 설정이 없는 환경을 사용한다.

```sh
(cd collector && python -m pytest -q tests)
(cd web && npm run typecheck && npm test)
(cd web && node --experimental-strip-types --test --test-isolation=none tests/*.test.ts)
(cd web && npm run build)
```

2026-12-14 푸시 전 재검사에서 수집기 97개, 웹 세부 테스트 43개와 타입 검사가 통과했다. 이전 구현 단계에서 npm test의 7개 파일과 로컬 빌드도 통과했다. SQLite·가짜 REST·PGlite 검증 범위와 실제 미검증 항목을 구분해 유지한다.
