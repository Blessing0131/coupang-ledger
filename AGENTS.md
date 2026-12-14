# AI 코딩 도구(Codex, Claude Code 등)를 위한 안내

이 저장소는 쿠팡 판매자가 자기 PC와 휴대폰으로 보는 장부다. 사용자는 개발을 모르는 판매자다.
변경을 요청받으면 아래를 지킨다.

## 먼저 읽을 것

[다음 작업자를 위한 인계 문서](docs/AI_HANDOFF.md)에서 구현 커밋, 검증 명령과 남은 작업을 확인할 수 있다.

작업 전에 [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)(무엇을 왜)와 [docs/ROADMAP.md](docs/ROADMAP.md)(어떤 순서로 어떻게)를 읽는다. 새 기능은 ROADMAP의 단계 순서를 따르고, 끝낸 단계는 상태를 `완료`로 고친다.
핵심만 옮기면:

- 일별 달력에서 날짜를 누르면 그날 팔린 상품·수량과 **상품별 마진**이 보여야 한다.
- 월 흐름: 매출 → 매입원가·판매비용 → 판매 마진 → 광고비·보험료·대출이자 등 고정지출 → 순수익.
- 원가나 판매비용이 없는 옵션은 0원으로 계산하지 말고 `마진 계산 대기`로 따로 보여 준다.
- 광고비를 두 번 빼지 않는다. 매출 기준 장부와 정산 기준 화면을 섞지 않는다.
- 판매비용: 수수료율은 쿠팡 매출내역 API(`serviceFeeRatio`)에서 자동, 로켓그로스 물류비·택배비·포장비는 사용자 입력(`/costs`, `web/lib/selling-costs.ts`). 쿠팡 값이 있어도 사용자 입력이 우선한다.
- 사용자가 직접 넣어야 하는 자료를 새로 만들면 `web/lib/attention.ts`에 빠졌을 때의 알림을 함께 추가한다(일별 첫 화면 '입력이 필요해요').
- 쿠팡 정산·지급은 메인과 하단 메뉴에 보여 주지 않는다(사용자가 헷갈린다고 함). 수집은 계속하고 화면은 숨은 '개발 중' 메뉴(`web/app/lab/`)에만 둔다.
- 사용자 요구가 바뀌면 `docs/REQUIREMENTS.md`를 먼저 고친다.

## 구조

- `collector/` 수집기와 트레이 프로그램(Python 3.12, 표준 라이브러리 + pystray·Pillow). 사용자 PC에서 돈다.
  - `ledger/app.py` 트레이 아이콘·상태 창·설정 창(tkinter)
  - `ledger/runner.py` 수집 한 번, `ledger/normalize.py` 쿠팡 응답 → 장부 한 줄
  - `ledger/coupang_client.py` 쿠팡 Open API(서명, 오류 분류). **읽기(GET)만** 한다
- `web/` 장부 화면(Next.js, Cloudflare Workers). 첫 화면은 `app/daily`, 정산·지급 화면은 `app/lab/`(개발 중 메뉴). `lib/ledger-core.ts`의 계산은 `collector`의 계산과 같아야 한다
- `supabase/schema.sql` 데이터베이스 구조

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
```

계산을 바꾸면 `collector/ledger/report.py`와 `web/lib/ledger-core.ts`를 함께 바꾸고, `web/tests/parity.test.ts`가 통과해야 한다.
