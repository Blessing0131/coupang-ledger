# 쿠팡 파일/API 포맷 조사 (장부 프로젝트용)

조사일: 2026-12-13. 1차 출처(developers.coupang.com, WING 도움말)는 이 환경에서 접근 불가(WebFetch client_error)였다.
따라서 아래 내용은 대부분 **실제 파일/응답을 파싱하는 GitHub 코드(강한 증거)** 와 셀러 블로그에 근거한다.
공식 문서로 직접 확인하지 못한 항목은 "미확인"으로 명시했다. 인용은 15단어 미만, 나머지는 의역.

주요 근거 저장소(모두 raw.githubusercontent.com 에서 읽음):
- minyeamer/linkmerce (쿠팡 광고센터/WING 정산/Open API 파서, 헤더 행 번호까지 코드에 있음)
- TDteddy/filedbupload_ecom `config/mappings.py` (판매분석 2P / 매출성장광고 / 첫구매광고 실제 헤더 매핑)
- TDteddy/cp_d_to_m (월별 판매분석 파일 비교 도구)
- kyw1984-code/hoonpro (판매분석 옵션별 파일 파서 `src/lib/insightFile.ts`, RG 입출고비 표, 재판매 옵션 판정)
- kwanwooi25/sellers-wand, kyw1984-code/coupang-ad-analysis (광고 보고서 43열 헤더)
- tickle1231102-cmd/AI_seller_insight (판매분석 샘플 파일 기반 정규화)
- stan070628/smart-seller-studio (revenue-history / settlement-histories / rg 실응답 필드)

---------------------------------------------------------------------

## 0. 먼저 알아야 할 핵심 결론

1. 판매분석 옵션별 파일의 실제 헤더는 **"옵션 ID"(공백 있음), "매출(원)", "판매량", "판매방식"** 이다. 현 파서의 정규화(공백/괄호 제거, 소문자) 결과 `옵션id`, `매출원`, `판매량`은 **맞다**. 단, 파일에는 **날짜 열이 없다**(기간은 파일명/다운로드 조건에서만 알 수 있음). 같은 파일에 `총 매출(원)`도 있어 `매출원`과 `총매출원`을 혼동하지 말 것.
2. 광고센터 매출성장 보고서의 광고비 열 이름은 **"광고비"** 이고, **"집행 광고비"** 는 신규 구매 고객 확보(NCA/첫구매) 보고서의 열이다. "집행광고비(원)"이라는 정확한 헤더는 어떤 코드/문서에서도 확인하지 못했다. 매출성장 보고서에는 "캠페인 ID"가 항상 있다.
3. 마켓플레이스 `revenue-history`에는 로켓그로스 매출이 **들어오지 않는다**(hoonpro 스키마 주석이 실계정 경험으로 명시). 로켓그로스는 `rg_open_api`의 주문 API로만 조회되며 금액은 판매가 x 수량뿐이고 수수료/정산액 필드가 없다. 로켓그로스 수수료/비용 전용 공식 Open API는 확인하지 못했다(WING 내부 `/tenants/rfm/v2/settlements/...` 화면 API와 엑셀 리포트만 확인됨).
4. 로켓그로스 정산 리포트는 두 종류 엑셀(판매 수수료 리포트 `CATEGORY_TR`, 입출고비/배송비 리포트 `WAREHOUSING_SHIPPING`)이며 헤더 위치가 다르다(아래 3절).
5. 반품 재판매 옵션의 등급(최상/상/중/하)은 공개 자료에서 확인하지 못했다. 확인된 것은 "새 옵션ID로 다시 판매, 등록상품ID 없음, 옵션명 자리에 8자리 숫자"뿐이다.

---------------------------------------------------------------------

## 1. WING 판매분석 > 옵션별 판매 엑셀 (SELLER_INSIGHTS_VENDOR_ITEM_METRICS_*.xlsx)

파일명 패턴: `SELLER_INSIGHTS_VENDOR_ITEM_METRICS_*.xlsx` (hoonpro, AI_seller_insight 테스트 픽스처명).

### 헤더 (파일 순서로 추정; TDteddy 매핑 순서 기준)
| # | 헤더(원문) | 의미/메모 |
|---|---|---|
| 1 | 옵션 ID | vendorItemId. 공백 포함. 숫자(엑셀에서 float로 읽히면 `.0` 붙을 수 있음) |
| 2 | 옵션명 | |
| 3 | 등록상품ID | sellerProductId. 반품 재판매 옵션은 비어 있을 수 있음(5절) |
| 4 | 카테고리 | |
| 5 | 판매방식 | 값 예: 로켓그로스 / 판매자배송 (hoonpro는 `includes('로켓그로스')`로 판정) |
| 6 | 매출(원) | 아래 "매출 의미" 참조 |
| 7 | 주문 | 주문 건수 |
| 8 | 판매량 | 수량 |
| 9 | 조회 | |
| 10 | 방문자 | |
| 11 | 장바구니 | |
| 12 | 구매전환율 | |
| 13 | 아이템위너 비율(%) | |
| 14 | 총 매출(원) | hoonpro가 취소 반영 전 gross로 사용 (TDteddy는 net으로 해석, 충돌) |
| 15 | 총 판매수 | 〃 |
| 16 | 총 취소 금액 (hoonpro는 "총 취소 금액(원)") | 두 저장소가 표기가 다름. 둘 다 허용할 것 |
| 17 | 총 취소된 상품수 | |
| 18 | 즉시 취소된 상품수 | |

신뢰도 메모: 열 이름 존재 자체는 두 저장소 + 샘플 픽스처가 일치(높음). 열 순서와 `총 취소 금액` 괄호 유무는 중간.
날짜 열이 있는 경우는 TDteddy의 `날짜`(DB 병합 시 추가한 열로 보임). 원본 다운로드 파일에는 없다고 보는 게 안전(hoonpro 주석: "파일 안에 날짜가 없다", AI_seller_insight README: 파일명의 YYYY-MM 또는 날짜 범위에서 추정, 없으면 사용자 입력).

### 예시 3행 (가짜)
| 옵션 ID | 옵션명 | 등록상품ID | 카테고리 | 판매방식 | 매출(원) | 주문 | 판매량 | 조회 | 방문자 | 장바구니 | 구매전환율 | 아이템위너 비율(%) | 총 매출(원) | 총 판매수 | 총 취소 금액 | 총 취소된 상품수 | 즉시 취소된 상품수 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 93000000001 | 블랙,FREE | 15000000001 | 패션잡화 | 로켓그로스 | 59,600 | 3 | 4 | 210 | 150 | 12 | 2.0% | 100 | 59,600 | 4 | 0 | 0 | 0 |
| 93000000002 | 화이트,M | 15000000001 | 패션잡화 | 판매자배송 | 29,800 | 1 | 1 | 80 | 60 | 3 | 1.7% | 100 | 29,800 | 1 | 0 | 0 | 0 |
| 93000000003 | 단일 | 15000000002 | 생활용품 | 로켓그로스 | 0 | 0 | 0 | 12 | 9 | 0 | 0.0% | 0 | 0 | 0 | 0 | 0 | 0 |

### 노트
- 헤더 행: 1행(헤더 1행, 이후 데이터). 합계 행: 확인하지 못함(hoonpro/TDteddy 모두 첫 시트 `sheet_to_json`/`read_excel` 그대로 행 처리, 합계 행 제외 로직 없음 -> 없을 가능성 높음, 중간).
- 인코딩: xlsx(바이너리). CSV 변환본은 확인 못 함.
- 매출 의미(충돌, 낮음~중간): TDteddy README는 `매출(원)`/`판매량`을 "취소 포함 총 매출/판매량"으로 쓰고, hoonpro는 `총 매출(원)`/`총 판매수`를 취소 차감 전 gross로, `총 취소 금액`을 별도 차감 대상으로 쓴다. 즉 취소가 `매출(원)`에 이미 빠졌는지는 **실제 파일로 `매출(원)`, `총 매출(원)`, `총 취소 금액` 관계를 검증해야 한다**(예: 매출 = 총 매출 - 총 취소 금액 인지).
- 금액은 고객 결제 기준 판매가(쿠팡 판매가는 부가세 포함가)로 보는 것이 일반적이나, 판매분석 도움말에서 VAT 포함을 명시한 문장은 확인하지 못함(중간).
- 취소 반영: 로켓그로스 주문 API는 취소 정보를 주지 않아(hoonpro 주석), 이 파일의 `총 취소된 상품수/금액`으로 보정한다.
- 신뢰도: 헤더 존재 높음 / 열 순서 중간 / 취소·VAT 의미 낮음~중간.
- 출처: https://raw.githubusercontent.com/TDteddy/filedbupload_ecom/HEAD/config/mappings.py , https://raw.githubusercontent.com/kyw1984-code/hoonpro/main/src/lib/insightFile.ts , https://raw.githubusercontent.com/TDteddy/cp_d_to_m/HEAD/README.md , https://github.com/tickle1231102-cmd/AI_seller_insight (README에 `옵션 ID`·`등록상품ID`·`매출(원)` 판별 열 기재)

---------------------------------------------------------------------

## 2. 쿠팡 광고센터 보고서

### 2-A. 매출 성장 광고 보고서 (상품광고 PA) - 엑셀(.xlsx)
linkmerce는 GraphQL로 보고서를 만들고 `…/excel-report?id=` 로 **xlsx**를 받는다. 보고서 단위(report_level)는 campaign / adGroup / vendorItem / keyword, 기간 구분은 total / daily. 최대 조회 30일(코드의 days_limit).

43열 전체 헤더(kyw1984-code/coupang-ad-analysis 샘플 컬럼 덤프 + sellers-wand 라벨 매핑 + TDteddy 매핑 일치):
`과금 방식`(TDteddy: 과금방식), `판매방식`, `광고유형`, `캠페인 ID`, `캠페인명`, `광고그룹`, `광고집행 상품명`, `광고집행 옵션ID`, `광고전환매출발생 상품명`, `광고전환매출발생 옵션ID`, `광고 노출 지면`, `키워드`, `노출수`, `클릭수`, `광고비`, `클릭률`,
`총 주문수(1일)`, `직접 주문수(1일)`, `간접 주문수(1일)`, `총 판매수량(1일)`, `직접 판매수량(1일)`, `간접 판매수량(1일)`, `총 전환매출액(1일)`, `직접 전환매출액(1일)`, `간접 전환매출액(1일)`,
`총 주문수(14일)`, `직접주문수(14일)`(공백 없음 주의), `간접 주문수(14일)`, `총 판매수량(14일)`, `직접 판매수량(14일)`, `간접 판매수량(14일)`, `총 전환매출액(14일)`, `직접 전환매출액(14일)`, `간접 전환매출액(14일)`,
`총광고수익률(1일)`, `직접광고수익률(1일)`, `간접광고수익률(1일)`, `총광고수익률(14일)`, `직접광고수익률(14일)`, `간접광고수익률(14일)`, `캠페인 시작일`, `캠페인 종료일`, `비고`
- **일별(daily) 보고서에는 맨 앞 또는 별도 `날짜` 열이 있다.** linkmerce는 `날짜`를 YYYYMMDD 정수(예 20261201)로 파싱한다(`CAST(날짜 AS BIGINT)` 후 `%Y%m%d`). 위 43열 샘플(합계형)에는 날짜가 없음 -> 합계/일별에 따라 다름.
- 광고비 열 이름은 `광고비`(원, 정수, 쉼표 문자열일 수 있음 - linkmerce가 `REPLACE(',','')` 처리). `집행광고비` 계열 헤더는 이 보고서에 없음.
- 캠페인 ID는 `104223915.0`처럼 float로 읽힐 수 있다(샘플). 문자열/정수 변환 필요.
- 행 구조: (날짜, 캠페인, 광고집행 옵션, 광고전환매출발생 옵션, 노출 지면) 조합 단위. 광고집행 옵션과 전환 옵션이 다를 수 있어 **광고전환매출발생 옵션ID가 아닌 `광고집행 옵션ID` 기준으로 광고비를 상품에 귀속**해야 한다(광고비는 집행 옵션에 발생). hoonpro도 `광고집행 옵션ID`로 옵션별 광고비를 쌓는다.
- 광고 노출 지면 값: 검색 영역 / 비검색 영역 / (그 외=외부 채널).
- 판매방식 값 예: `3P`(WING), `Retail`(서플라이어 허브) 주석 - linkmerce.  과금 방식 값 예: `cpc`.
- 합계 행: 확인 못 함. 헤더 행: linkmerce `ExcelTransformer` 기본(1행) 사용(별도 header 지정 없음) -> 1행 헤더로 보임(중간).
- VAT: **미확인**. 보고서의 `광고비`가 VAT 포함/별도인지 문서에서 찾지 못했다(ampm 글도 언급 없음). 광고센터 정산/세금계산서 기준과 대조 필요(낮음).
- 인코딩: xlsx.

예시 3행(가짜, 일별):
| 날짜 | 캠페인 ID | 광고그룹 | 광고집행 옵션ID | 광고전환매출발생 옵션ID | 광고 노출 지면 | 키워드 | 노출수 | 클릭수 | 광고비 | 총 주문수(1일) | 총 전환매출액(1일) | 총 전환매출액(14일) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 20261201 | 100000001 | 새 광고 그룹 | 93000000001 | 93000000001 | 검색 영역 | 여성 티셔츠 | 12000 | 40 | 18,400 | 2 | 59,600 | 89,400 |
| 20261201 | 100000001 | 새 광고 그룹 | 93000000001 | 93000000002 | 비검색 영역 | - | 90938 | 4 | 3,100 | 0 | 0 | 29,800 |
| 20261202 | 100000002 | 새 광고 그룹 | 93000000003 | 93000000003 | 검색 영역 | - | 500 | 1 | 650 | 0 | 0 | 0 |

### 2-B. 신규 구매 고객 확보(첫구매/NCA) 광고 보고서
linkmerce 헤더: `캠페인 ID`, `소재 ID`, `소재`, `광고집행 옵션 ID`(옵션 뒤 공백 있음), `광고 노출 지면`, `노출수`, `클릭수`, `집행 광고비`, `참여수`, `평균 재생 시간`, `날짜`.
TDteddy 전체 목록(첫구매광고): 날짜, 과금방식, 운영 방식, 판매방식, 캠페인 ID, 캠페인 이름, 캠페인 시작일, 캠페인 종료일, 광고 목표, 노출수, 클릭수, 클릭률, **집행 광고비**, 동영상 3초 조회, 평균 재생 시간, 25/50/75/100% 재생수, 동영상 3초 조회당 비용, 참여수, 광고그룹 ID, 광고그룹, 광고 ID, 광고 이름, 소재, 광고집행 옵션 ID, 광고집행 상품명, 노출 영역, 노출된 키워드, 소재 영역, 소재 ID, 소재 내용, 옵션 ID, 상품, 랜딩 페이지 유형/ID/명.
- `집행 광고비`(띄어쓰기 있음)는 이 보고서에만 확인됨. 현 파서의 `집행광고비`(공백 제거)와 정규화 후 일치하므로 **이 보고서는 통과**하지만 `캠페인 ID`가 있어 현 규칙(캠페인ID 있으면 거부)에 걸린다.
- 이 보고서는 매출 전환 열이 없다(광고비/노출/클릭/참여 중심).

### 2-C. 일별 리포트 / 매출성장 화면 CSV 단일 형식은 확인 못 함
요청 문구의 "집행광고비(원)", "date/category/카테고리" 헤더를 쓰는 쿠팡 광고센터 CSV는 어떤 공개 코드에서도 찾지 못했다. 현 파서가 기대하는 형식(날짜 + 집행광고비(원), 캠페인ID 없음)은 아마 (a) 광고센터 대시보드 일별 CSV 또는 (b) 사용자가 만든 요약본일 가능성이 있다. 실제 파일 샘플로 확인 필요(낮음).

- 신뢰도: 2-A 높음(3개 저장소 일치), 2-B 높음, 2-C 낮음.
- 출처: https://raw.githubusercontent.com/minyeamer/linkmerce/main/src/linkmerce/core/coupang/advertising/report/transform.py , .../models.sql , .../extract.py , https://raw.githubusercontent.com/kwanwooi25/sellers-wand/main/components/pages/AdReportAnalysis/const.ts , https://raw.githubusercontent.com/kyw1984-code/coupang-ad-analysis/main/.tmp/excel_info.txt , https://raw.githubusercontent.com/TDteddy/filedbupload_ecom/HEAD/config/mappings.py

---------------------------------------------------------------------

## 3. 로켓그로스 정산 리포트 (WING > 정산 > 로켓그로스 정산현황)

경로(블로그): WING > 정산 > 로켓그로스 정산현황 > 정산 리포트 목록에서 상세 열기, 최종지급액 열에서 진입 (newneek.co/@windly/article/33798). 공제 항목: 판매수수료, 상계금액(밀크런 이용액, 광고비), 풀필먼트 비용(입출고, 보관, 배송, 반품 회수, 재입고, 반출).

### 3-A. 정산현황 목록 JSON (WING 내부 API, 비공개/비공식)
`/tenants/rfm/v2/settlements/status/api` (POST) 응답 `settlementStatusReports[]`:
`settlementGroupKey`, `settlementRatio`, `finalSettlementAmount`, `settlementPeriodStartDate`, `settlementPeriodEndDate`, 그리고 `settlementStatusReportDetail`:
`totalSalesAmount`(판매액), `totalRefundedAmount`(취소액, 음수), `totalTakeRateAmountWithVat`(판매수수료, VAT 포함), `totalSellerDiscount`, `totalSellerFundedInstantDiscount`, `totalSellerFundedDownloadDiscount`, `totalPayableAmount`(지급액), `totalMilkRunDeductionAmount`(밀크런), `totalAdSalesDeductionAmount`(광고비 상계), `totalAdditionalDeductionAmount`(정산 차감), `totalNegativeDeductionAmount`(추가 상계), `totalFinalCfsFeeDeductionAmount`(풀필먼트 전체 비용), `totalWarehousingFeeDeductionAmount`(입출고비), `totalFulfillmentFeeDeductionAmount`(배송비), `totalStorageFeeDeductionAmount`(보관비), `totalCreturnReverseShippingFeeDeductionAmount`(반품 회수비), `totalCreturnGradingFeeDeductionAmount`(반품 재입고비), `totalVreturnHandlingFeeDeductionAmount`(반출비), `totalBarcodeLabelingFeeDeductionAmount`(바코드 부가 서비스비), `totalLastSettlementUnpaidCfsDeductionAmount`(지난 정산 미납), `totalPastCfsDeductionAmount`(기납부), `totalCarryOverSettlementDeductionAmount`(다음 정산 이월), `totalCfsInventoryCompensationAmount`(재고 손실 보상).
- 한글 주석은 linkmerce `models.sql` 원문 기준. 날짜는 UTC 문자열이라 +9시간 보정(linkmerce).
- 기간 합계 API `/profit-status/search`: `totalWarehousingFeeAmount`(입고비), `totalFulfillmentFeeAmount`(출고 배송비), `totalStorageFeeAmount`, `totalVreturnHandlingFeeAmount`, `totalVreturnShippingFeeAmount`, `totalCreturnGradingFeeAmount`, `totalBarcodeLabelingFeeAmount`, `totalCfsVatAmount`, `totalCfsAmountWithVat`(hoonpro). 요청 본문 `recognitionDateFrom/To`(UTC ISO), 끝 날짜가 미래면 500.
- 리포트 생성 흐름(hoonpro): `/request-download/api`(`sellerReportType`: `CATEGORY_TR` | `WAREHOUSING_SHIPPING`, `settlementGroupKeys`) -> `/download-list/api`(`downloadStatus: COMPLETED`) -> `/download/api/v2`(파일 URL).
- VAT: 판매수수료는 `...WithVat` 로 VAT 포함 합계; 풀필먼트 비용은 hoonpro가 "윙 출고배송비에 부가세를 더해야 한다(x1.1)"로 처리 -> **풀필먼트 항목은 VAT 별도 금액 + `totalCfsVatAmount` 별도**로 보인다(중간).

### 3-B. 판매 수수료 리포트 엑셀 (`CATEGORY_TR`)
헤더 행: **3행(0-based `header = 2`)**. 열(순서):
`주문ID`, `등록상품 ID`, `옵션ID`, `SKU ID`, `등록상품명`, `옵션명`, `카테고리ID`, `카테고리명`, `거래유형`, `정산유형`, `판매가(A)`, `판매수량(B)`, `판매액(A*B)`, `쿠팡지원할인(C)`, `매출금액(A*B-C)`, `즉시할인쿠폰(D)`, `다운로드쿠폰(E)`, `판매자할인쿠폰(D+E)`, `정산대상액`, (코드 주석에 `판매수수료율(%,VAT별도)`), `판매수수료`, `판매수수료 VAT`, `매출인식일`, `정산주기(종료일)`
- `거래유형` 값: `주문 정산`, `주문 정산취소`. `정산유형` 값: `주정산`, `월정산`.
- 수수료와 수수료 VAT가 별도 열(합산해 사용). 매출인식일은 날짜, 금액 정수.
예시:
| 주문ID | 옵션ID | 거래유형 | 정산유형 | 판매가(A) | 판매수량(B) | 판매액(A*B) | 쿠팡지원할인(C) | 즉시할인쿠폰(D) | 판매자할인쿠폰(D+E) | 정산대상액 | 판매수수료 | 판매수수료 VAT | 매출인식일 | 정산주기(종료일) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 9100000001 | 93000000001 | 주문 정산 | 주정산 | 14900 | 2 | 29800 | 0 | 0 | 0 | 26000 | 3000 | 300 | 2026-12-02 | 2026-12-07 |
| 9100000002 | 93000000002 | 주문 정산취소 | 주정산 | 14900 | -1 | -14900 | 0 | 0 | 0 | -13000 | -1500 | -150 | 2026-12-03 | 2026-12-07 |
| 9100000003 | 93000000003 | 주문 정산 | 월정산 | 9900 | 1 | 9900 | 500 | 0 | 0 | 8000 | 1100 | 110 | 2026-12-03 | 2026-12-31 |

### 3-C. 입출고비/배송비 리포트 엑셀 (`WAREHOUSING_SHIPPING`)
시트 2개: `입출고비`, `배송비`. **헤더가 2행으로 병합**: 7행과 8행(1-based)이며 데이터는 9행부터(linkmerce가 7행/8행을 합쳐 사용, 8행 값이 있으면 우선). 열:
`주문ID`, `배송ID`, `등록상품 ID`, `옵션ID`, `SKU ID`, `등록상품명`, `옵션명`, `1차`, `2차`(카테고리 1/2차), `개별포장 상품 사이즈`(극소형/소형/중형/대형1/대형2/특대형), `물류센터`, `거래유형`, `정산유형`, `판매수량`, `발생비용(A)`, `할인가(B)`, `추가비용`, `주문일`, `매출인식일`, `정산주기(종료일)`
- `거래유형` 값: `입출고비 정산`, `입출고비 정산취소`, `배송비 정산`, `배송비 정산취소`. (linkmerce 주석에 `단품 판매가`, `단품 기준 구매 수량` 열도 있으나 현행 fields 목록에는 없음 -> 버전별 차이 가능.)
- 상단 1~6행은 요약/안내 영역(합계 행 존재 가능, 내용 미확인).
- 금액: `발생비용(A)`에 입출고비 또는 배송비, `할인가(B)`는 프로모션 할인가. VAT 포함 여부 미확인(요금표는 VAT 별도 기준이므로 파일도 별도일 가능성, 중간~낮음).
- 보관비/입고비/반출비 등은 **주문 단위 리포트에 없고** 기간 합계(3-A)로만 제공됨(hoonpro가 "입고비/보관비 등"을 합계 한 줄로 처리).

### 3-D. 로켓그로스 입출고/배송 비용 표 (요금 계산기 입력)
- 입력: 카테고리(약 96개 묶음, 1차/2차) x 판매가 구간(0~5천, 5천~1만, 1~1.5만, 1.5~2만, 2~3만, 3~4만, 4~5만, 5~6만 ... 이상) x 사이즈 6단계(극소형, 소형, 중형, 대형1, 대형2, 특대형).
- 3개 요금: 정가 / 프로모션가 / 저가 전용할인가(판매가 14,000원 미만). hoonpro가 옮긴 WING 엑셀(2026-11-27 조회, **VAT 별도**, 상품 1개 1주문 기준 입출고비+배송비 합계)에서 프로모션 종료일 2027-01-31.
- 예(악세서리 가방, 판매가 0~1만원, 정가, 사이즈 순서 극소형~특대형): 3,850 / 4,150 / 5,000 / 6,400 / 7,900 / 11,900원. 프로모션가(0~5천): 2,500 / 3,250 / 3,950 / 4,650 / 6,600 / 8,100원. (입출고비 몫: 정가 1,650~2,400원.)
- 전체 표는 hoonpro `src/data/rgFees.json`(직접 확인한 건 구조와 첫 묶음뿐). 카테고리별 값이 다르므로 장부에는 사용자가 WING에서 받은 엑셀을 업로드하거나 `입출고비/배송비 리포트` 실제값을 쓰는 방식을 권장.

- 신뢰도: 3-A/3-B/3-C 헤더 높음(linkmerce 파서, 실제 파일 대상), 3-C 헤더 행 위치 높음, VAT 관련 중간, 3-D 값은 2차 자료라 중간.
- 출처: https://raw.githubusercontent.com/minyeamer/linkmerce/main/src/linkmerce/core/coupang/wing/settlement/transform.py , .../models.sql , https://raw.githubusercontent.com/kyw1984-code/hoonpro/main/src/lib/wingActual.ts , .../src/components/Coupang/WingActualCard.tsx , .../src/lib/rgFees.ts , .../src/data/rgFees.json , https://newneek.co/@windly/article/33798

---------------------------------------------------------------------

## 4. Coupang Open API 응답 필드

공식 문서(미접속): https://developers.coupang.com/ko/api/settlement/sales-detail-query (linkmerce 주석의 링크)

### 4-A. 매출내역 조회 revenue-history (마켓플레이스)
`GET /v2/providers/openapi/apis/api/v1/revenue-history`
- 요청: `vendorId`, `recognitionDateFrom`, `recognitionDateTo`(yyyy-MM-dd, 종료일은 **어제까지만**), `token`(첫 페이지도 **빈 문자열로 반드시 전송**, 누락 시 400), `maxPerPage`(코드는 50). linkmerce는 한 번에 31일 제한으로 분할.
- 응답: `code`, `data[]`, `nextToken`(없으면 빈 값).
- `data[]` 필드: `orderId`, `saleType`(`SALE` | `REFUND`), `saleDate`(결제일), `recognitionDate`(매출인식일), `settlementDate`, `finalSettlementDate`(선택), `deliveryFee{ amount, fee, feeVat, settlementAmount }`, `items[]`.
- `items[]` 필드: `productId`(=등록상품ID, stan070628은 `sellerProductId`라 표기해 둘 다 처리 필요), `vendorItemId`, `vendorItemName`, `quantity`, `salePrice`, `coupangDiscountCoupon`, `saleAmount`, `sellerDiscountCoupon`, `downloadableCoupon`, `serviceFee`, `serviceFeeVat`, `settlementAmount`, 그리고 `couranteeFee`, `couranteeFeeVat`, `storeFeeDiscount`, `storeFeeDiscountVat`(100meAiStore 계약 코드에 존재).
- 요청하신 `serviceFeeRatio`: **어떤 저장소에서도 응답 필드로 확인하지 못했다**(미확인). 수수료율은 `serviceFee / saleAmount`로 계산하는 것이 안전.
- 금액은 정수 원. `REFUND`는 음수로 올 수 있음(100meAiStore `_signed` 처리).
- 수수료: 수수료는 `serviceFee`(VAT 별도) + `serviceFeeVat` 로 분리됨(linkmerce는 합산해 저장). 정산액 `settlementAmount`는 수수료와 쿠폰이 반영된 값. saleAmount의 VAT 포함 여부는 명시 문서 못 찾음(판매가 기준이므로 포함이 일반적, 중간).
- **로켓그로스 포함 여부**: 포함되지 않음. hoonpro: "마켓플레이스 매출내역에는 한 건도 들어오지 않아 그로스 매출이 통째로 빠졌다". linkmerce도 클래스 설명을 "마켓플레이스 매출내역"으로 한정. 단, 반품 재판매 옵션은 매출내역에서만 보인다는 hoonpro 주석이 있어(5절) 일부 그로스 유래 옵션이 섞일 가능성은 있음(낮음~중간, 상충).

### 4-B. 지급내역 settlement-histories
`GET /v2/providers/marketplace_openapi/apis/api/v1/settlement-histories?vendorId=&revenueRecognitionYearMonth=YYYY-MM`
- 응답 `data[]`는 월 안의 주(WEEKLY) 단위 배열(stan070628 "실응답 검증"): `totalSale`(정산매출), `serviceFee`, `settlementTargetAmount`(매출-수수료), `settlementAmount`(1차 지급), `lastAmount`(2차 지급), `deductionAmount`(차감), `settlementDate`(지급일). 일부 저장소는 `finalAmount`, `status`, `settlementType`(주정산/월정산/추가지급)을 가정하나 **미검증**이므로 필드 존재 여부를 방어적으로 처리할 것.
- 인식(구매확정) 기준이라 이번 달은 부분 반영. 마켓플레이스 전용(로켓그로스 지급 아님으로 보임, 중간).

### 4-C. 로켓그로스 주문 목록
`GET /v2/providers/rg_open_api/apis/api/v1/vendors/{vendorId}/rg/orders`
- 요청: `paidDateFrom`, `paidDateTo` (**yyyymmdd**), `nextToken`. 조회 기간 최대 **30일**, 분당 50회(요청 간 1.3초 대기), 헤더 `X-MARKET: KR`. 단건: `/rg/order/{orderId}`.
- 응답: `data[]` + `nextToken`. 각 주문: `orderId`, `vendorId`, `paidAt`(epoch **밀리초**, 문자열일 수 있음), `orderItems[]`: `vendorItemId`, `productName`, `salesQuantity`, `unitSalesPrice`(문서에는 `salesPrice` 표기도 있어 둘 다 처리), `currency`(KRW).
- 수수료/정산/취소/쿠폰 필드 없음. 취소는 별도 처리 필요(판매분석 파일의 취소 열 또는 반품/취소 요청 API). 권한 없으면 `data: null`(파트너센터에서 RG Open API 권한 신청 필요).
- 금액: `unitSalesPrice`는 단가(원). VAT 포함 여부 명시 없음(판매가이므로 포함이 일반적).

### 4-D. 로켓그로스 재고 요약
`GET /v2/providers/rg_open_api/apis/api/v1/vendors/{vendorId}/rg/inventory/summaries` (옵션 `vendorItemId`, `nextToken`)
- 응답 `data[]`: `vendorId`, `vendorItemId`, `externalSkuId`, `inventoryDetails.totalOrderableQuantity`, `salesCountMap.SALES_COUNT_LAST_THIRTY_DAYS`(쿠팡 집계 30일 판매수) + `nextToken`.

### 4-E. 로켓그로스 수수료/비용 전용 Open API
- 확인하지 못함. 비용은 WING 내부 정산 화면 API/엑셀(3절)로만 확보 가능하다고 이 저장소들이 판단(hoonpro는 크롬 확장프로그램으로 읽음). 공식 문서 직접 확인 불가이므로 "없음"으로 단정하지 말 것(낮음).

예시 3행(가짜, rg/orders 평탄화):
| orderId | paidAt(epoch ms) | vendorItemId | productName | salesQuantity | unitSalesPrice | currency |
|---|---|---|---|---|---|---|
| 9100000001 | 1796083200000 | 93000000001 | 티셔츠 블랙 FREE | 2 | 14900 | KRW |
| 9100000002 | 1796086800000 | 93000000002 | 티셔츠 화이트 M | 1 | 14900 | KRW |
| 9100000003 | 1796090400000 | 93000000003 | 양말 단일 | 3 | 3300 | KRW |

- 신뢰도: 4-A 필드 높음(linkmerce+2개), serviceFeeRatio 없음, RG 미포함 중간~높음, 4-B 중간, 4-C/4-D 높음, 4-E 낮음.
- 출처: https://raw.githubusercontent.com/minyeamer/linkmerce/main/src/linkmerce/core/coupang/api/settlement/transform.py , .../models.sql , .../extract.py , https://raw.githubusercontent.com/minyeamer/linkmerce/main/src/linkmerce/core/coupang/api/rocket_growth/extract.py , .../transform.py , https://raw.githubusercontent.com/stan070628/smart-seller-studio/main/src/lib/listing/coupang-client.ts , https://raw.githubusercontent.com/GeonAhGim/100meAiStore/main/packages/store_core/channel_finance_contracts.py , https://raw.githubusercontent.com/kyw1984-code/hoonpro/main/supabase-schema.sql

---------------------------------------------------------------------

## 5. 반품 재판매(그로스 반품 재판매/반품마켓) 등급 옵션 최상/상/중/하

확인된 사실(hoonpro 코드/주석, 실계정 자료):
- 쿠팡이 반품된 물건을 **새 옵션(vendorItemId)으로 반값 수준에 다시 판매**한다. 판매자의 상품 목록(승인된 상품 API)에는 안 나오고, 매출내역/판매 데이터에서만 관측된다(`status: observed`).
- 등록상품ID(sellerProductId)가 **없다**. 옵션명 자리에 쿠팡 내부 **8자리 숫자**가 온다(예 `73074131`). 상품명에는 원 상품명 + 옵션명이 붙어 있다. hoonpro는 `business_type=growth` + 목록에 없음 + 옵션명이 숫자(길이 충분)면 재판매로 판정하고, 상품명 접두어로 원 상품에 묶는다.
- 순이익 계산에서 재판매 옵션의 원가는 0으로 본다(재고를 새로 사입하지 않았으므로).
- 등급(최상/상/중/하) 문자열이 옵션명 접미사나 별도 필드로 오는지, 등급별 수수료율/입출고비가 다른지는 **공개 자료에서 확인하지 못함**(newneek/windly 글에도 등급 언급 없음). 사실로 단정 금지.
- 신뢰도: 새 vendorItemId/등록상품ID 없음/숫자 옵션명 중간~높음, 등급·수수료 차이 낮음(미확인).
- 출처: https://raw.githubusercontent.com/kyw1984-code/hoonpro/main/src/lib/productGroup.ts , .../src/lib/coupang.ts , .../tests/coupang.test.ts

---------------------------------------------------------------------

## 장부 코드에 반영할 점

1. 판매분석 파서: 헤더 정규화 시 `옵션 ID`->`옵션id`, `매출(원)`->`매출원`, `판매량`, `판매방식`은 그대로 맞다. 단 `총 매출(원)`->`총매출원`과 구분(완전일치로만 매칭, startswith/contains 금지). 날짜 열 없음 전제: 파일명(YYYYMMDD-YYYYMMDD, YYYY-MM)에서 기간을 추정하되 못 찾으면 사용자에게 기간을 입력받는다.
2. 판매분석에서 `총 취소 금액`/`총 취소 금액(원)`, `총 취소된 상품수`, `즉시 취소된 상품수`를 선택 열로 읽어 두고, 실제 파일 1개로 `매출(원)` vs `총 매출(원)` - 취소금액 관계를 검증한 뒤(문서 충돌) 순매출 계산식을 확정한다. 확정 전에는 UI에 "취소 반영 여부 미확인" 표시.
3. `판매방식` 값은 `includes('로켓그로스')`로 판정(정확 일치 대신). 옵션ID는 `.0`이 붙은 float 문자열을 정수 문자열로 정규화.
4. 광고 파서: 매출성장 보고서는 `캠페인 ID` + `광고집행 옵션ID` + `광고비`가 정상이다. 현재 "캠페인ID 있으면 거부" 규칙은 **정식 광고 보고서를 거부**하게 되므로, 보고서 종류를 3가지로 구분: (a) 매출성장 상품광고(광고비), (b) 신규구매고객확보(집행 광고비), (c) 단순 일별 요약(날짜+집행광고비(원)). 캠페인ID 존재를 거부 사유 대신 "상세 보고서" 감지 신호로 쓰고 날짜+옵션 단위로 합산하면 이중집계를 피할 수 있다.
5. 광고 날짜: `날짜`는 YYYYMMDD 정수/문자열(20261201). `YYYY.MM.DD`는 `캠페인 시작일/종료일`용. 광고비/주문 수치에 쉼표 문자열 대응.
6. 광고비 귀속 키는 `광고집행 옵션ID`(전환 옵션 아님). 광고 VAT 포함 여부는 미확인이므로 설정 토글(기본: 보고서 값을 그대로 쓰고 "VAT 별도/포함 확인 필요" 표기)로 두고, 광고센터 세금계산서/정산표 1건과 대조해 확정한다.
7. 로켓그로스 데이터 소스 분리: revenue-history는 마켓플레이스만, 로켓그로스 매출은 `rg/orders`(결제일 기준, 수수료·정산액 없음, 취소 없음) 또는 판매분석 파일/정산 리포트로 가져온다. 채널(channel) 열을 PK에 포함해 둘이 덮어쓰지 않게 한다(hoonpro 스키마 참고).
8. 로켓그로스 정산 리포트 import 추가: `CATEGORY_TR`(헤더 3행, `판매수수료`+`판매수수료 VAT` 합산, `거래유형`의 `주문 정산취소` 음수 처리)와 `WAREHOUSING_SHIPPING`(시트 `입출고비`/`배송비`, 헤더 7~8행 병합, 데이터 9행~). 보관비/입고비/반출비/광고 상계/밀크런은 주문 단위가 아니므로 정산 기간 합계(3-A 필드) 별도 입력/관리.
9. revenue-history 어댑터: `token=""` 첫 호출에 명시, 종료일을 어제로 clamp, `productId`/`sellerProductId` 둘 다 허용, `serviceFee + serviceFeeVat`를 총 수수료로 계산, `saleType=REFUND` 음수 처리. `serviceFeeRatio` 필드에 의존하지 말 것.
10. rg/orders 어댑터: `paidDateFrom/To`는 yyyymmdd, 30일 이내로 분할, `paidAt`은 epoch ms를 KST로 변환(UTC 함정 주의), `unitSalesPrice`/`salesPrice` 둘 다 허용, 분당 50회 제한(1.3초 간격), `data: null`은 권한 오류로 처리.
11. 반품 재판매 옵션: 등록상품ID 없음 + 옵션명 8자리 숫자 + 목록 미존재를 재판매 후보로 플래그하고 원가 0 취급 옵션을 제공. 등급(최상/상/중/하) 파싱은 실제 데이터 확인 전까지 구현하지 말고, 원 옵션명 문자열을 그대로 보존한다.
12. VAT 기준 통일: 판매가/매출은 VAT 포함(가정), 판매수수료는 VAT 별도+VAT 열 분리 합산, 풀필먼트 요금표는 VAT 별도(x1.1 필요), 광고비는 미확인. 각 입력 소스마다 "VAT 포함 여부" 메타 필드를 두는 것을 권장.
13. 남은 확인 과제: 실제 판매분석 파일과 광고 일별 CSV 각 1개, 정산 리포트 2종 1개씩을 사용자에게 받아 헤더 행 위치/합계 행/인코딩을 직접 확인(이 조사에서는 실파일 접근 불가).
