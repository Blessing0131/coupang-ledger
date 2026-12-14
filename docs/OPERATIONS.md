# 쿠팡 장부 운영 검증과 월 마감

2026-12-13 · 시작한 main과 독립 검토 기준이 모두 `4099344a04038d124d7b07c3e7e7c9e0e8e1fe37`이었다. 시작할 때 변경 파일은 없었다. 운영 자료를 읽거나 쓰지 않았고 배포·푸시하지 않았다. 테스트에 사용한 장부는 가상 자료다.

## 적용 순서와 되돌리는 방법

1. 트레이에서 **끄기**를 누르고 예약 수집도 멈춘다. 기존 프로그램을 보관한다. Windows 기본 위치는 `%LOCALAPPDATA%\CoupangLedger`이며 경로를 바꿨다면 지정된 DB를 쓴다. 기존 SQLite 파일 전체를 안전한 별도 위치에 복사한다. WAL 파일이 있다면 SQLite 백업 기능으로 한 파일에 백업한다. 설정 파일이나 DB를 공개 저장소에 올리지 않는다.
2. Supabase의 전체 백업을 확보하고 별도 테스트 프로젝트에서 복원이 되는지 확인한다. 최소한 claims, sales, 주문·지급, 재고·원가·비용, 일별 업로드와 실행 이력을 함께 보존한다. 변경 전 표별 행 수와 월 합계도 남긴다. 기존 서버에는 [claim_shipments.sql](../supabase/claim_shipments.sql)을 먼저 적용한다. 신규 설치는 schema.sql에 열이 들어 있다. 기존 재고·일별·판매비용 설치 순서는 README를 따른다. SQL 적용 전 새 수집기가 배송 수량을 올리면 업로드가 실패할 수 있다.
3. 수집기와 웹을 함께 교체한다. SQLite는 기존 claims 표에 열이 없을 때 같은 폴더에 `before-claims-*.sqlite3`를 만들고 무결성을 검사한 뒤 nullable 텍스트 열 하나를 추가한다. 이전 행의 배송 정보는 NULL로 남는다. 새 열에는 배송번호별 취소 수량만 JSON으로 담는다. 기존 거래 키와 출고 연결은 그대로 둔다. 첫 실행은 소규모 기간으로 검증한 뒤 범위를 넓힌다.
4. 문제가 생기면 수집을 중지한 채 현재 자료를 다시 백업한다. 새 열은 구버전에서 무시할 수 있으므로 삭제하지 않는다. 자료 복원이 필요한 경우 이전 백업을 별도 경로와 테스트 프로젝트에 복원하고 SQLite `PRAGMA integrity_check` 결과가 ok인지 확인한다. 같은 시점의 로컬·서버 자료로 건수, 합계, 원가·재고 연결을 검증하고 변경 이후 입력 내역을 별도로 대조한 뒤 전환한다. 구버전의 환불 덮어쓰기 문제가 있어 검증 전 자동 수집을 재개하지 않는다.
5. 격리 검증에서 구버전 SQLite 1행을 두 번 열어 값 보존과 단일 백업을 확인하고 별도 파일로 복구했다. PGlite에서 기존 반품 1행에 추가 SQL을 두 번 적용하고 JSON 저장 및 다른 DB로 행 복구를 검증했다. 별도 테스트에서 전체 schema.sql과 재고 뷰, 출고·반품을 실행했다. 실제 Supabase 전체 복원, 실계정 권한, Windows 실행 파일은 검증하지 않았다.

## 1. 거래 정확성

변경 파일은 수집기의 ledger/normalize.py, store.py, report.py, export.py, coupang_client.py, schema_sqlite.sql, 웹의 lib/ledger-core.ts, lib/supabase/load.ts, supabase/schema.sql과 claim_shipments.sql이다. 검증은 collector/tests/test_accuracy.py, web/tests/accuracy.test.ts, stock.test.ts, parity.test.ts에서 한다.

| 가상 사례와 손계산 | 수정 전 관찰 | 수정 후 |
| --- | --- | --- |
| 같은 옵션 10,000원 두 묶음 중 한 개 완료 반품 | Python·웹 0원 | 월·일 순액 10,000원 |
| 10,000원과 16,000원 중 두 번째 묶음만 반품 | 첫 수정의 평균 배분 13,000원 | 원 배송번호로 10,000원 |
| 같은 날 별개 환불 4,000원과 6,500원 | 1줄 −6,500원 | 순서를 바꿔 재수집해도 2줄 −10,500원 |
| 같은 응답에 4,000원 한 줄 추가 | 기존 키 충돌 | 2회 처리 후에도 3줄 −14,500원 |
| 11월 정산 20,000원, 원가 3,000원 두 개 | 14,000원 | 14,000원 |
| 12월 원가 5,500원으로 변경 후 10,000원 환불 | −4,500원 | −10,000 + 3,000 = −7,000원 |
| 같은 날 두 환불, 원가 3,000원 두 개 | 웹 500원 | −10,500 + 6,000 = −4,500원 |
| 원판매 원가 누락 | 새 원가를 쓸 위험 | 해당 상품 이익 미확정 |

기존 parity 자료도 다시 계산했다. 11월 환불 2개가 각각 8,000원 대신 원판매 7,200원으로 환입되면서 월 이익이 1,559,809원에서 1,558,209원으로 바뀌었다. tests/fixtures/snapshot.json의 해당 기대값만 갱신했다.

- [공식 매출내역](https://developers.coupang.com/ko/api/settlement/sales-detail-query)은 주문, SALE/REFUND, 결제·인식·정산일, 옵션 ID와 수량·금액을 제공한다. 옵션 ID는 상품 식별자다. 개별 환불 고유 ID나 매번 반환되는 환불 단위는 확인되지 않았다. 상품 노출 ID도 대조 키로 쓸 수 없다.
- 같은 주문·유형·옵션·인식일 안에서 출처, 결제일, 수량, 매출·할인·수수료·정산액이 같은 기존 줄을 한 조회 묶음에서 한 번씩만 재사용한다. 순서가 달라도 개수만큼 보존한다. 추가 줄의 `#review:N`은 저장 위치 표시다. 쿠팡 거래 번호로 취급하지 않는다. 배송비도 같은 방식이다. 환불은 모두 대조 대상이고 같은 묶음의 추가 줄은 별도로 경고한다. **정정·누락·중복 페이지를 구분하지 못하면 과거 줄도 남아 잠정 합계가 클 수 있다.** 서로 다른 실행에서 구별 불가능한 같은 금액 한 줄씩만 회신되면 재조회와 신규를 판별할 수 없다. Wing 거래별 자료로 대조해야 한다. 과거에 덮어쓴 환불은 원천이 다시 제공하는 범위만 재수집할 수 있다.
- [발주서 v5](https://developers.coupang.com/ko/api/shipments/po-list-query-paging-by-day)와 [반품 목록 v6](https://developers.coupang.com/ko/api/returns/return-cancellation-request-list-query)의 공개 형식을 반영했다. 주문 금액은 정수 및 KRW units 형식을 읽는다. 완료 반품의 cancelCount를 원 배송번호부터 차감한다. purchaseCount는 주문 수량이다. 묶음이 없는 기존 기록은 남은 수량까지만 가중평균으로 배분한다. 가격이 다르면 대조 경고가 뜬다. 주문과 연결되지 않은 수량도 별도로 보인다.
- 정산 손익에서 실제 출고 원가 연결을 우선한다. 연결이 없으면 원판매 인식일의 원가 이력을 이용한다. 원판매 후보가 여럿이거나 수량 초과, 원가 불명이면 계산 대기다. 원가 환입은 재고 이동을 생성하지 않는다. 실제 재입고는 검수 후 기존 재고 화면에서 처리한다. 이 단계는 계산 테스트로 검증했고 월 마감에서 거래 표시도 확인했다. API 버전 변경은 첫 실계정 사용 전 조회·페이지·금액 단위를 소량 표본으로 재확인해야 한다.

## 2. 월 마감 대조

**수집 상태 → 월 마감 대조** 또는 개발 중 메뉴의 `/lab/closing`. 기존 웹 조회 범위 안의 지난 3개월 중 하나를 선택한다. 서버 모드는 로그인 필수다. 일반 파일 모드에는 거래 원본을 추가로 노출하지 않는다.

| 금액 | 한국 날짜와 자료 | 포함·제외 |
| --- | --- | --- |
| 주문액 | 판매자배송 주문일, 로켓그로스 결제일 | 판매자배송은 상품 주문액에서 할인과 완료 취소·반품을 뺀다. 배송비 제외. 로켓그로스는 단가×수량, 취소·반품 확인 전 총액 |
| Wing 매출 | 판매일별 Wing 판매분석 상품 파일 | 파일 순매출을 사용한다. 주문 추정치 제외. 판매 방식이 없는 요약은 채널에 억지로 나누지 않는다 |
| 정산 대상액 | 매출내역 API 인식일 | 상품·배송비, 음수 환불 포함. 수수료가 이미 반영되어 재차감하지 않는다. 입금액·지급일과 구분한다. 주문과 연결되지 않으면 미분류 |
| 광고비 차감액 | 판매일 매출 − 같은 날 집행 광고비 | 광고센터 일별 CSV 우선, 일별 보관값 보조. 수기 광고비 중복 경고. 채널별로 임의 배분하지 않는다 |
| 판매 마진 | 판매일 Wing 매출 − 출고 연결 원가 또는 적용일 원가 − 판매비용 | 사용자 수수료율 우선, API 비율 보조. 수수료에 VAT를 포함하고 물류비는 입력 설정을 따른다. 포장비 포함. 광고는 합계에서 한 번 더 뺀 별도 값. 고정비·반품 추가비 제외. 확정 순이익으로 쓰지 않는다 |

1. 같은 달·배송 방식·판매일 조건을 맞춘다. 주문일과 Wing 판매일 차이, 그달 이후에 완료된 반품, 쿠폰·할인, 매출 인식 지연과 수수료를 확인한다. 일별에서 파일을 보완한다. 월 합계가 같아도 날짜·옵션별 차이 절댓값 합과 수량 차이를 확인한다.
2. 날짜와 옵션을 열면 연결된 주문·접수번호와 차감 내역이 보인다. 인식일 정산에서는 환불·다른 달 결제·미분류·수수료 차이를 확인한다. 안내 사유는 확인할 후보이며 실제 증빙은 별도로 확인한다.
3. 상품별 파일에는 주문별 내역이 없으므로 **Wing 거래별 원본과 한 줄씩 대조**에서 개인정보 없는 다섯 열을 제목 없이 탭으로 붙여 넣는다. 날짜, 판매자배송/로켓그로스/미분류, 주문번호, 옵션번호 또는 DELIVERY, 정수 금액 순이다. 주문은 주문일·주문·옵션별 순액 한 줄, 정산은 인식일 기준 개별 줄과 음수 환불을 쓴다. 엑셀에서 번호를 텍스트 형식으로 유지한다. 비교는 브라우저에서만 하고 저장하지 않는다.
4. 양쪽에서 한 줄씩 일치시키고 남은 줄을 표시한다. 양쪽 미매칭 절댓값 합은 서로 다른 두 금액을 모두 더하므로 순차액과 다르다. 예컨대 10,000원과 9,500원이면 순차액 −500원이고 미매칭 합은 19,500원이다. 자료 누락이나 미분류, 미해결 환불이 있으면 마감 보류다. 설명된 차이를 자동 승인하거나 이월하는 기능은 없다.

이전에는 월 거래 대조 화면이 없었다. 가상 2026년 11월 30일치에서 두 채널 차이 각 0원, 판매 마진 5,300원과 3,520원, 광고비 900원, 광고 차감 후 마진 7,920원을 확인했다. 두 채널에 −500원과 +500원을 넣어 차이가 사라지지 않는 것도 검증했다. [화면](verification/closing.png)과 [거래 펼침](verification/drill.png)은 별도의 −500원 사례다. **실제 Wing 미설명 차이 0원은 미검증**이다.

변경 파일은 web/lib/closing.ts, compare.ts, supabase/daily.ts, supabase/load.ts, data.ts, web/app/lab/page.tsx, lab/closing/page.tsx, lab/closing/Compare.tsx, lab/settlement/page.tsx, tests/closing.test.ts다.

## 3. 수집과 복구

[수집 상태](verification/status.png)에서 판매자배송·로켓그로스 주문, 반품, 즉시취소, 매출, 지급의 마지막 성공과 조회 구간, 다시 받아야 할 구간을 본다. 새 기록부터 남는다. 기존 이력에 없는 기간 정보는 추정하지 않는다. 조회 성공은 API가 목록 끝까지 응답했다는 뜻이다. 빈 응답이 과거 자료의 완전성을 보장하지 않는다.

- 수정 전 매출 실패에도 success였고 기간 지정과 업로드 상태가 없었다. 이제 부분 실패는 partial로 저장하고 성공한 줄은 올린다. 주문 필수 단계 실패나 공통 인증·통신 장애로 전체 롤백하면 해당 실행에서 확인하지 못한 구간이 남는다. 현재 재고는 과거 날짜로 조회할 수 없어 지정 수집에서 제외한다.
- 첫 수집은 기본 90일 전부터 시작하고 평소에는 14일 전과 항목별 마지막 정상 조회일 중 이른 날부터 조회한다. 90일 넘게 꺼 둔 PC도 마지막 기록이 있으면 공백을 요청한다. 이전 기록이 없거나 API가 오래된 구간을 거부하면 자동 복구를 보장할 수 없다. 이 경우 최근 자료부터 기간을 나누어 다시 조회하고, 미복구 구간은 수동 대조한다.
- **PC 트레이 → 상태 보기 → 기간 지정 다시 가져오기**에서 `2026-11-01 2026-11-30`처럼 입력한다. 시작·종료일 포함이다. 원래 주문일, 반품 접수일, 환불 인식일이 다르면 각 날짜를 포함해야 한다. 명령줄은 collector 폴더에서 `python -m ledger run --from 2026-11-01 --to 2026-11-30`이다. 실행 환경의 실제 설정을 사용하므로 검증용 명령과 구분한다.
- [주문](https://developers.coupang.com/ko/api/shipments/po-list-query-paging-by-day)과 [반품](https://developers.coupang.com/ko/api/returns/return-cancellation-request-list-query)은 요청당 최대 31일, [로켓그로스 주문](https://developers.coupang.com/ko/api/rocket-growth/rg-order-apilist-query)은 30일, 매출은 28일씩 나눠 어제까지만 요청한다. [지급](https://developers.coupang.com/ko/api/settlement/settlement-detail-query)은 인식월 단위로 조회한다. 이 제한은 한 번에 요청하는 범위다. 계정별로 복구할 수 있는 가장 오래된 날짜는 확인되지 않았다. 당일 인식 매출은 다음 날 다시 확인한다.
- 로켓그로스 취소·반품과 개별 물류 정산, 조회가 거부되거나 원천에서 사라진 구간은 이 수집기로 복원할 수 없다. Wing에서 해당 기간의 판매분석과 정산 내역을 내려받고 광고센터 CSV를 확보한다. 일별에 판매·광고 자료를 올리고 월 마감에서 주문과 정산을 별도로 붙여 대조한다. 지급은 Wing 지급 명세와 개발 중 지급 화면을 대조한다. 원가와 물류비는 판매비용에서 보완한다. 이 과정은 사라진 API 행을 자동 생성하지 않는다.
- 웹 업로드는 pending, success, failed로 기록한다. 실패하면 마지막 업로드 기준점을 전진시키지 않는다. 완전히 단절되면 웹에 즉시 알릴 수 없으므로 PC 상태를 먼저 본다. 연결 복구 뒤 다음 수집에서 빠진 줄과 최근 30건의 실행 이력을 다시 올린다. 과거 재수집·부분 실패·업로드 실패는 최근 전체 성공 시각을 갱신하지 않는다. 수기 비용 내려받기는 PC에서 별도 경고한다.

가상 장부에서 6월 1일부터 11월 30일까지 장기 공백, 실패 구간 부분 복구, 페이지 반복, 업로드 장애, 같은 기간 재실행을 검사했다. 11월 1~30일 CLI 두 번의 결과는 다음과 같다. 11월 30일 기준이므로 매출은 29일까지다.

| 자료 | 1회 | 2회 |
| --- | --- | --- |
| 주문 | 210줄 · 6,142,400원 | 210줄 · 6,142,400원 |
| 취소·반품 | 22줄 · 40개 | 22줄 · 40개 |
| 매출내역 정산 대상 | 179줄 · 4,084,667원 | 179줄 · 4,084,667원 |
| 지급 최종액 | 5줄 · 4,697,271원 | 5줄 · 4,697,271원 |

가짜 REST 서버에서도 지정 기간의 환불 2줄 −10,500원과 조회 범위가 두 번 동일했다. 운영 API나 네트워크 장애 복구는 실제로 시험하지 않았다. Windows 트레이는 코드 경로와 문법을 확인했고 실제 Windows 화면은 확인하지 못했다.

변경 파일은 collector/ledger의 runner.py, coverage.py, store.py, fetch.py, jobs.py, status.py, tools.py, export.py, app.py, __main__.py, web/app/status/page.tsx, components/PageHeader.tsx, lib/data.ts, ledger-core.ts다. 회귀 검사는 test_recovery.py, test_sections.py, test_review_fixes.py, test_rocket_growth.py, test_supabase_sync.py와 accuracy.test.ts에 있다.

## 4. 모바일

Chromium 터치 뷰포트 360×780, 가상 자료, 외부 요청 차단 조건에서 Playwright로 확인했다. 첫 캡처는 수집 상태 수정 후, 일별 UI 변경 전이다. 실제 휴대폰 기종과 사용자 관찰은 검증 범위 밖이다.

- [변경 전](verification/before.png) 월 합계의 123,456,789원과 잠정 표시가 넘치고 달력이 메뉴에 겹쳤다. [변경 후](verification/after.png) 오늘 실적·광고비·자료 대기·실패 링크가 먼저 보인다. [0원](verification/zero.png)과 [자료 없음](verification/empty.png)을 분리했다. 달력 자체는 좌우로 스크롤한다.
- [입력 경로](verification/connected.png)는 별도 테스트 복사본에서 보고서와 알림 조회 결과만 가상 값으로 대체했다. 실제 DailyReportForm을 사용했다. 자료 대기를 한 번 탭하면 [파일 선택·저장](verification/form.png)이 보인다. 펼친 뒤 파일 선택 위치가 화면 위에서 753.5px에서 435.5px로 바뀌었다. 파일을 전송하지 않았다. 파일 모드는 저장 대신 연결 안내를 보여준다.
- 일별·수집 상태·월 마감에서 문서 폭은 360px였고 달력 내부를 제외한 주요 금액, 링크, 버튼의 가로 넘침 검사는 0건이었다. 월 마감에서 날짜와 옵션을 펼치고 가상 거래 한 줄의 불일치 0줄 표시까지 확인했다. 모든 입력 경로의 2탭 도달 여부는 미검증이다. 실제 판매자가 첫 화면에서 오늘 매출·광고·누락을 찾는 시간을 관찰해야 30초 목표를 판정할 수 있다.

변경 파일은 web/app/daily/page.tsx, DailyReportForm.tsx, app/globals.css, lib/attention.ts, components/PageHeader.tsx와 tests/attention.test.ts다.

## 재현 명령과 결과

프로젝트 의존성은 격리된 Python 3.12 환경의 pytest와 web의 npm ci로 설치했다. 검증용 DB는 메모리 또는 임시 경로를 사용했다. 실제 연결 변수가 없는 환경에서 실행한다.

| 단계 | 명령과 실행 위치 | 결과 |
| --- | --- | --- |
| 시작 | 저장소에서 git rev-parse HEAD, git diff --stat 4099344a04038d124d7b07c3e7e7c9e0e8e1fe37 HEAD | 일치. 수집기 84개 통과, 웹 기존 5개 파일과 타입 검사 통과 |
| 정확성 | collector에서 python -m pytest -q tests/test_accuracy.py, web에서 node --experimental-strip-types tests/accuracy.test.ts | 초기 신규 테스트 양쪽 각 3개 실패. 배송번호 추가 사례도 수정 전 실패. 최종 통과 |
| 월 마감 | web에서 node --experimental-strip-types tests/closing.test.ts | 5개 통과 |
| 복구 | collector에서 python -m pytest -q tests/test_recovery.py | 최초 3개 실패, 최종 5개 통과 |
| DB와 재고 | web에서 node --experimental-strip-types tests/stock.test.ts | PGlite 포함 전체 실행에서 통과 |
| 전체 | collector에서 python -m pytest -q tests | 97개 통과 |
| 전체 | web에서 npm run typecheck, npm test, node --experimental-strip-types --test --test-isolation=none tests/*.test.ts | 타입 검사, 테스트 파일 7개, 세부 테스트 43개 통과 |
| 화면·빌드 | web에서 LEDGER_SNAPSHOT_PATH로 가상 JSON을 지정하고 npm run dev -- -H 127.0.0.1 -p 3245, npm run build | Playwright에서 /daily, /status, /lab/closing 모두 HTTP 200. 최초 샌드박스 빌드에서 TypeScript 출력 파싱 실패, 운영 연결 변수를 비워 권한 검토 후 재실행한 최종 빌드 통과 |

격리 CLI 검증은 collector에서 아래 명령을 두 번 실행했다. Linux 예시이며 사용자 설정 파일과 연결 환경을 읽지 않는다.

```sh
mkdir -p /tmp/cli-demo
env -i PATH="$PATH" LEDGER_DB_PATH=/tmp/cli-demo/ledger.sqlite3 SNAPSHOT_PATH=/tmp/cli-demo/demo.json python -m ledger --env /dev/null run --mock --today 2026-11-30 --from 2026-11-01 --to 2026-11-30
```
