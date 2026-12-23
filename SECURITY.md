# 보안 확인 안내

이 프로그램은 쿠팡 판매 정보를 다룹니다. 그래서 **무엇을 어디로 보내는지 직접 확인할 수 있게** 모든 코드를 공개합니다.
아래 내용이 코드와 다르면 쓰지 마세요.

## 프로그램이 연결하는 곳 (전부)

| 어디 | 왜 | 코드 위치 |
| --- | --- | --- |
| `wing.coupang.com`, `advertising.coupang.com`, `ads.coupang.com` | 사용자가 연결한 전용 Edge 창에서 상품별 판매와 광고비 보고서를 조회·다운로드 | `web/pc/browser-reports.mjs` |
| `api.commerce.naver.com` | 사용자가 연결한 SELF 앱 인증 POST와 주문 조회 GET. ID, 서명, 시각 또는 접근 토큰과 조회 조건만 전송 | `web/pc/naver.mjs` |
| `api-gateway.coupang.com` | 쿠팡 주문·정산 정보 읽기 (읽기만 함) | `collector/ledger/coupang_client.py` |
| `www.namhaeunsong.net` | 남해운송 주문 상태·배송비 조회. 설정한 회원 아이디·API 키·주문번호를 HTTPS로 전송 | `collector/ledger/namhae_client.py` |
| `api.ipify.org` | 이 PC의 인터넷 주소(IP) 확인. 쿠팡 등록 IP와 같은지 보려고 | `collector/ledger/runner.py` |
| `api.frankfurter.dev` | 위안→원 시장 환율 받기(하루 한 번, 날짜만 보내고 받기만 함. 장부 데이터·키는 보내지 않음). 연습 모드에서는 연결하지 않음 | `collector/ledger/fx.py` |
| 내가 만든 Supabase 주소 | 장부 데이터 저장 (내 계정) | `collector/ledger/supabase_sync.py` |
| `api.telegram.org`, 디스코드 웹훅 | 알림. 설정했을 때만 | `collector/ledger/alerts.py` |
| `cdn.jsdelivr.net` | 장부 화면 글꼴(Pretendard) | `web/app/layout.tsx` |

전용 Edge는 쿠팡 로그인 과정과 사이트 리소스 로딩에 필요한 주소에도 접속할 수 있습니다. 장부는 비밀번호 입력을 받지 않습니다. 로그인 세션이 있는 `ReportProfile`, 보고서 경로 파일과 로컬 확인 기록은 공유하지 마세요. 연결 해제는 자동 확인만 끕니다. 사용을 중단할 때는 전용 창에서 로그아웃하세요. 개발자 서버는 없습니다. 개발자는 내 데이터를 볼 수 없습니다.

## 쿠팡에서 하는 일

- **읽기만 합니다.** 주문 확인, 발송 처리, 가격 변경 같은 "쓰기" 요청은 코드에 없습니다.
  `coupang_client.py`에서 `"GET"` 말고 다른 요청이 없는지 확인할 수 있습니다.
- 구매자 이름·주소·전화번호는 **저장하지 않습니다.** 장부 표에 그런 칸이 아예 없고, 시험(`collector/tests`)이 이를 감시합니다.

## 남해운송에서 하는 일

- 주문 조회(`EX_301`)를 실행합니다. 장부에는 주문·상품 식별자, 상품명과 상태, 배송비와 결제 여부를 저장합니다.
  응답에 있으면 상품별 수량·위안 단가(또는 합계로 계산한 단가)·옵션·상품 주소·상태가 바뀐 때와 주문일도 저장합니다(`collector/ledger/namhae_fields.py`, `supabase/namhae_stock.sql`).
- 수취인 이름·주소·전화·메일, 개인통관고유부호, 송장번호, 주문 채팅, 남해운송 오류 글과 응답 전문은 **저장하지 않습니다**. 위 목록에 없는 칸(모르는 칸)도 저장하지 않습니다.
- 개발자용 응답 점검(`python -m ledger namhae-inspect`, 설정 창 '개발자에게 보낼 응답 점검 복사')은 개인정보 칸 값을 가리고, 모르는 칸은 모양(글자 수 등)만 보여 줍니다. 응답 원문은 파일로 남기지 않습니다.
- 장부 화면에서 올리는 남해운송 엑셀은 브라우저 안에서만 읽고 매입 줄(상품·수량·단가)만 저장합니다. 수취인·연락처·주소·통관부호 칸은 읽지 않습니다(`web/lib/namhae-format.ts`).

## 비밀값이 있는 곳

| 비밀값 | 저장 위치 | 주의 |
| --- | --- | --- |
| 쿠팡 Access Key·Secret Key | 내 PC `%LOCALAPPDATA%\CoupangLedger\.env` | 암호화되지 않은 글자 파일입니다. PC를 다른 사람과 같이 쓰면 주의하세요 |
| 남해운송 API 키 | 같은 파일 | 남해운송 연결에 사용합니다. 장부 서버로 보내지 않습니다 |
| Supabase secret key | 같은 파일 | 장부 데이터를 모두 읽고 쓸 수 있는 키입니다. 누구에게도 보내지 마세요 |
| Supabase publishable key | Cloudflare 변수 | 공개돼도 되는 키입니다. 로그인해야 데이터를 볼 수 있습니다 |

- [문제 해결 정보 복사]로 만든 글에는 키가 들어가지 않습니다 (`collector/ledger/tools.py`의 `support_report`).
- 진단 글에는 쿠팡 응답의 칸 이름과, 정해 둔 수량·금액·상태·날짜·상품번호·상품명 값만 들어갑니다. 반품 사유나 배송 메모처럼 구매자가 적은 글, 주문번호, 처음 보는 칸은 글자 수만 남깁니다(`collector/ledger/diagnose.py`의 `redact`).
- 수집기는 PC 장부가 읽도록 날짜·옵션별 주문 수량과 금액을 같은 PC의 `pc-orders.json`에 남깁니다. 구매자 정보와 주문번호는 넣지 않습니다. 휴대폰용 비공개 저장본에는 날짜별 합계만 들어갑니다.
- 텔레그램·디스코드 실패 알림에는 쿠팡이 돌려준 오류 원문(업체코드·IP가 섞일 수 있음)을 넣지 않습니다. 원문은 PC 상태 창에만 남습니다.
- 장부 화면에는 로그인한 계정만 들어갈 수 있고, 로그인 계정은 하나만 만들 수 있습니다 (`supabase/schema.sql` 맨 아래).

## 직접 확인하는 방법

1. **AI에게 맡기기 (쉬움).** ChatGPT, Claude 등에 이 저장소 주소를 주고 이렇게 물어보세요.
   > 이 저장소 코드가 쿠팡 키나 판매 데이터를 `SECURITY.md`에 적힌 곳 말고 다른 곳으로 보내는지, 쿠팡에 쓰기 요청을 하는지 확인해 줘.
2. **글자로 찾기.** GitHub 저장소 위쪽 검색창에서 `https://`, `urlopen`, `fetch(` 를 찾아보면 연결하는 곳이 모두 나옵니다.
3. **실행 파일 확인.** Releases 의 `CoupangLedger.exe` 는 GitHub Actions(`.github/workflows/build-exe.yml`)가 이 저장소 코드로 만든 것입니다.
   Actions 탭의 실행 기록에서 어떤 코드로 만들었는지 볼 수 있습니다.

## 문제를 발견하면

GitHub 저장소의 Issues 에 적어 주세요. 키나 판매 정보는 적지 마세요.


### PC 장부의 선택적 자동 반영

| 목적지 | 전송 자료 | 구현 |
| --- | --- | --- |
| 수집기에 설정한 기존 Supabase의 비공개 Storage | 2026년 WING 일별·옵션별 판매와 취소 수량·금액, 상품명·등급·마진, 광고비와 월 확정액, 월 비용 항목과 금액, 반영 시각 | `web/pc/prepare-online.mjs`, `web/pc/online-sync.mjs` |

PC에서만 수집기 설정의 비밀 키를 읽습니다. 온라인 반영을 켜도 쿠팡 키, 주문 원문, 구매자 정보, 개인 메모, 주소 경로, 엑셀과 DB 원본을 전송하지 않습니다. 사용자 지정 상품명과 등급에는 개인 정보를 입력하지 마세요. 비공개 버킷을 확인한 뒤 고정 경로 한 곳만 갱신하며, 공개 URL을 만들지 않습니다. PC 화면은 127.0.0.1로만 열립니다. 전송을 끄더라도 이미 보낸 조회 파일은 유지됩니다.

| 목적지 | 전송 자료 | 구현 |
| --- | --- | --- |
| 계정의 기존 Cloudflare Worker | 실제 확인된 본인 계정 식별자와 장부 한 파일의 기간 제한 조회 주소를 비밀 변수로 설정 | `web/pc/bind-viewer.mjs` |
| 설정된 Supabase Storage | 로그인한 본인 확인 후 해당 장부 파일만 읽기 | `web/app/api/pc-ledger/route.ts` |

서명 주소 자체가 읽기 권한입니다. 로그, 공개 파일과 브라우저로 보내지 않습니다. 개발자용 [갱신 안내](docs/PC-SYNC.md)를 참조하세요.

스마트스토어 상품주문번호와 상품번호는 로컬 전용 smartstore.sqlite3에 저장됩니다. 기존 수기 공유는 날짜·수량·매출만 전송합니다. 별도 손익 공유를 선택하면 일별 비용 항목의 금액과 확인 표시를 기존 비공개 Supabase 조회본에 추가합니다. 원본 주문과 상품·옵션 번호, 고객 정보, 네이버 발급 정보는 전송하지 않습니다. 발급 정보는 같은 PC 루프백에서 입력하며 Windows DPAPI CurrentUser로 암호화한 .naver.env에 보관합니다. 같은 Windows 계정에서 실행 중인 프로그램은 복호화할 수 있습니다. naver-status.json과 개인 자료 폴더는 공유하지 마세요. last-sync.json에는 마지막으로 검증한 조회본과 프로젝트 식별용 해시 및 반영 시각만 남습니다.
