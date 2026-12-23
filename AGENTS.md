# AI 코딩 도구(Codex, Claude Code 등)를 위한 안내

이 저장소는 쿠팡 판매자가 자기 PC와 휴대폰으로 보는 장부다. 사용자는 개발을 모르는 판매자다.
변경을 요청받으면 아래를 지킨다.

## 먼저 읽을 것

**지금 이어서 할 일과 순서는 [docs/HANDOFF-OFFICE.md](docs/HANDOFF-OFFICE.md)에 있다(2026-12-23).** 상태가 바뀌면 그 문서의 1장과 9장을 고친다.

**사용자 PC에서 작업할 때**

- 실제 장부가 있는 `%LOCALAPPDATA%\CoupangLedgerPC`와 `%LOCALAPPDATA%\CoupangLedger`를 열거나 검색하지 않는다. 그 안의 자료를 읽는 명령(`pc/check-copy.mjs`, `python -m ledger ...`)은 사람이 직접 실행하게 알려 준다.
- `node pc/server.mjs`와 `PC-Ledger.cmd`는 실제 장부를 연다. 화면 시험은 `--demo`를 붙인다.
- 이 저장소는 공개다. 실제 금액, 상품명, 업체코드, 키, 화면 캡처, 엑셀을 커밋·이슈·PR에 넣지 않는다.
- 프로그램 전환과 되돌리기(`desktop/switch-update.ps1`), 자료 덮어쓰기, PR 합치기, `main`에 올리기, 포크의 Sync fork, Supabase·Cloudflare 설정 변경은 매번 먼저 묻는다. 포크의 `main`은 휴대폰 화면에 자동 배포된다.

작업 전에 [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)(무엇을 왜)와 [docs/ROADMAP.md](docs/ROADMAP.md)(어떤 순서로 어떻게)를 읽는다. 이미 쓰던 장부를 새 버전으로 바꾸는 순서(PR 합치는 순서, Supabase SQL 실행 순서, 새 exe, .env)는 [docs/UPDATE_GUIDE.md](docs/UPDATE_GUIDE.md)에 있다. 새 기능은 ROADMAP의 단계 순서를 따르고, 끝낸 단계는 상태를 `완료`로 고친다. 월 마감 대조·기간 재수집·환불 원가 작업의 인계와 남은 확인은 [docs/AI_HANDOFF.md](docs/AI_HANDOFF.md)에 있다.
핵심만 옮기면:

- 일별 달력에서 날짜를 누르면 그날 팔린 상품·수량과 **상품별 마진**이 보여야 한다.
- 월 흐름: 매출 → 매입원가·판매비용 → 판매 마진 → 광고비·보험료·대출이자 등 고정지출 → 순수익.
- 원가나 판매비용이 없는 옵션은 0원으로 계산하지 말고 `원가·비용 입력 필요`(예전 이름 `마진 계산 대기`)로 따로 보여 준다.
- 화면 문구는 REQUIREMENTS 3장 끝 **화면 용어** 표의 말을 그대로 쓴다(예: `쿠팡 광고비 뺀 마진`, `상품을 알 수 없는 광고비`, `개당 배송·물류비`, `확인할 일 N가지`). 새 말이 필요하면 표에 먼저 더한다.
- 광고비를 두 번 빼지 않는다. 매출 기준 장부와 정산 기준 화면을 섞지 않는다.
- 판매비용: 수수료율은 쿠팡 매출내역 API(`serviceFeeRatio`)에서 자동, 로켓그로스 물류비·택배비·포장비는 사용자 입력(`/costs`, `web/lib/selling-costs.ts`). 쿠팡 값이 있어도 사용자 입력이 우선한다.
- 사용자가 직접 넣어야 하는 자료를 새로 만들면 `web/lib/attention.ts`에 빠졌을 때의 알림을 함께 추가한다(일별 첫 화면 '확인할 일 N가지'). 알림의 링크는 고칠 칸으로 바로 가게(`/costs#option-옵션ID`, `/purchases#fx-daily` 처럼 `#이름`) 하고, 그 화면에 `components/HashTarget.tsx`를 넣어 접힌 칸이 펼쳐지게 한다.
- 장부 화면은 Cloudflare Workers **무료 요금제**에서 돈다. 요청 한 번에 바깥 호출(Supabase 조회·로그인 확인 포함)이 **50번**을 넘으면 화면 전체가 "This page couldn't load"(500)로 깨진다. 화면 하나(페이지 요청 하나)에서 Supabase를 30번 넘게 읽지 않는다. 더 필요하면 `app/api/attention`처럼 따로 읽는 경로로 나눈다. 개발자 검토 모드에서 조회 수를 세어 본다.
- 쿠팡 정산·지급은 메인과 하단 메뉴에 보여 주지 않는다(사용자가 헷갈린다고 함). 수집은 계속하고 화면은 숨은 '개발 중' 메뉴(`web/app/lab/`)에만 둔다.
- 사용자 요구가 바뀌면 `docs/REQUIREMENTS.md`를 먼저 고친다.

## 구조

- `collector/` 수집기와 트레이 프로그램(Python 3.12, 표준 라이브러리 + pystray·Pillow). 사용자 PC에서 돈다.
  - `ledger/app.py` 트레이 아이콘·상태 창·설정 창(tkinter)
  - `ledger/runner.py` 수집 한 번, `ledger/normalize.py` 쿠팡 응답 → 장부 한 줄
  - `ledger/coupang_client.py` 쿠팡 Open API(서명, 오류 분류). **읽기(GET)만** 한다
- `web/` 장부 화면(Next.js, Cloudflare Workers). 첫 화면은 `app/daily`, 정산·지급 화면은 `app/lab/`(개발 중 메뉴). `lib/ledger-core.ts`의 계산은 `collector`의 계산과 같아야 한다
- `supabase/schema.sql` 데이터베이스 구조. 새 SQL 파일을 만들면 실행 순서를 README·`docs/UPDATE_GUIDE.md`·`web/demo/db.ts`(`DEMO_SQL_FILES`)·`collector/ledger/tools.py`(`SQL_TABLES`) 네 곳에 같은 순서로 더한다(수집기 테스트가 맞춰 본다)

## 반드시 지킬 것

1. 쿠팡에 쓰기 요청(POST·PUT·DELETE)을 추가하지 않는다. 주문·상품을 바꾸는 기능은 만들지 않는다.
2. 구매자 이름·주소·전화번호를 저장하는 칸을 만들지 않는다.
3. 새 외부 주소로 데이터를 보내는 코드를 넣으면 `SECURITY.md`의 표도 같이 고친다.
4. 키·비밀번호를 코드나 문서에 넣지 않는다. 설정은 `.env`(수집기)와 Cloudflare 변수(화면)로만 받는다.
5. 화면 문구는 쉬운 한국어로 쓴다. 사용자는 개발 용어를 모른다.

## 바꾼 뒤 확인

```bash
cd collector && python -m pip install pytest && python -m pytest -q tests
cd web && npm ci && npm run typecheck && npm test
cd web && node --no-warnings pc/check.mjs && node --no-warnings --test --test-isolation=none pc/*.test.mjs   # PC 장부, Node 24
```

테스트 개수는 문서에 적지 않는다(명령만). 화면을 바꾸면 `cd web && npm run demo`(개발자 검토 모드)로 휴대폰 폭(390px)에서 가로로 넘치지 않는지 본다.

계산을 바꾸면 `collector/ledger/report.py`와 `web/lib/ledger-core.ts`를 함께 바꾸고, `web/tests/parity.test.ts`가 통과해야 한다.
