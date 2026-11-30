# 쿠팡 판매 장부

쿠팡 판매자의 주문·정산·이익을 휴대폰과 PC에서 한곳에 보는 장부.
사용자 PC가 쿠팡에서 데이터를 가져오고(수집기), 장부 화면은 인터넷에서 본다.

```
쿠팡 Open API → 사용자 PC 수집기(로컬 SQLite) → Supabase → 장부 웹앱 → 휴대폰·PC
```

## 처음 쓰는 분

- **설치와 사용은 설명서를 따라 하세요.** 1편 설치·사용, 2편 서버 설정(GitHub·Supabase·Cloudflare), 3편 수정·문제 해결.
- **프로그램 내려받기:** 오른쪽 [Releases](../../releases/latest) → `CoupangLedger.exe`
- **무엇을 어디로 보내는지:** [SECURITY.md](SECURITY.md)
- **AI로 고치고 싶을 때:** 설명서 3편, AI용 안내는 [AGENTS.md](AGENTS.md)

## 라이선스와 책임

[MIT 라이선스](LICENSE)로 공개합니다. 누구나 무료로 쓰고 고치고 나눌 수 있습니다.
이 프로그램은 **있는 그대로** 제공되며, 사용하다 생긴 손해에 대해 만든 사람은 책임지지 않습니다.
쿠팡 Open API 이용 약관을 지키는 것과 장부 숫자를 실제 정산과 확인하는 것은 사용자의 몫입니다.

## 지금 있는 것 (1~4단계)

| 폴더 | 내용 |
| --- | --- |
| `collector/ledger/` | 수집기. 표준 라이브러리만 사용(Python 3.10 이상) |
| `collector/ledger_app.pyw` | 트레이 프로그램(사용자가 쓰는 화면). exe 로 묶어서 준다 |
| `collector/tests/` | 테스트 42개 |
| `web/` | 장부 화면(Next.js). 휴대폰 우선 |
| `supabase/schema.sql` | Supabase에 만들 표 구조 |
| `.env.example` | 설정 예시. `.env`로 복사해서 쓴다 |

수집기가 하는 일:

- **연습 모드:** 키 없이 가짜 쿠팡 데이터로 전체 흐름을 돌린다.
- **최근 기간 다시 가져오기:** 첫 실행은 90일, 이후는 매번 14일. 그래서 PC가 꺼져 있던 기간도 따라잡는다.
- **중복 방지:** 주문번호 기준으로 덮어쓴다. 몇 번을 돌려도 합계가 같다.
- **개인정보 미저장:** 구매자 이름·주소·전화번호 칸이 없고, 테스트가 이를 감시한다.
- **오류별 대응:**

    | 오류 | 대응 |
    | --- | --- |
    | 500 | 1·2·4·8초로 늘려 가며 재시도 |
    | 429 | Retry-After만큼 대기 |
    | 401/403 | 키 만료·IP 미등록 알림 |
    | 400 | 재시도 없이 즉시 중단 |

- **실행 이력:** 끝나지 않은 이전 실행을 찾아서 알린다.
- **알림:** 실패했을 때만 보낸다(디스코드·텔레그램 선택).
- **사전 경고:** 키 만료 14일 전과 공인 IP가 바뀌었을 때 경고한다.
- **원가 이력:** 원가를 적용 시작일과 함께 쌓는다. 원가가 없는 상품은 이익에서 빼고 `원가 미입력`으로 표시한다.

## 실행 (Windows PowerShell 기준)

```powershell
cd collector
copy ..\.env.example .env
python -m ledger run --mock        # 가짜 데이터 수집
python -m ledger demo-costs        # 가짜 원가 입력 (2개 상품은 일부러 비움)
python -m ledger report            # 이번 달 요약
python -m ledger report --month 2026-10
python -m ledger runs              # 수집 이력
python -m pip install pytest      # 처음 한 번
python -m pytest -q tests
```

## 장부 화면 (web)

수집기가 실행될 때마다 `web/data/snapshot.json`을 새로 쓰고, 장부 화면은 이 파일을 읽는다.
Supabase를 연결하면 같은 화면이 Supabase에서 읽고, 원가·비용 입력 화면이 열린다.

| 화면 | 내용 |
| --- | --- |
| 이번 달 | 정산액 → 원가·비용 → 예상이익 영수증, 주문금액과 하루별 막대, 다음 지급 |
| 상품별 | 상품별 판매수량·정산액·원가·이익, 원가 미입력 상품을 맨 위에 |
| 지급 | 지급 예정과 완료 내역 |
| 수집 상태 | 데이터 종류, 마지막 성공, 키 만료일, 최근 수집 이력 |

처음 한 번 Node.js LTS(20.9 이상)를 설치하고 실행한다.

```powershell
cd web
npm install
npm run dev            # PC에서 http://localhost:3000
npm run dev:phone      # 같은 와이파이 휴대폰에서 http://PC의IP:3000
```

## Supabase 연결 (휴대폰에서 어디서든 보기)

```
사용자 PC 수집기 ──(Secret key)──▶ Supabase ◀──(로그인 + Publishable key)── 장부 화면(web)
                 ◀── 원가·비용 내려받기 ──┘
```

- 수집기는 수집이 끝나면 이번에 바뀐 줄만 Supabase에 올린다. 처음 연결할 때는 전부 올린다.
- 원가와 비용은 장부 화면에서 입력하고, 수집기가 다음 실행 때 내려받는다.
- Supabase에 실패해도 로컬 장부는 그대로이고, 실패 알림을 보낸다.
- 장부 화면은 `web/.env.local`에 주소와 Publishable key가 있으면 Supabase 모드(로그인 필요)로, 없으면 파일 모드(로그인 없음)로 동작한다.
- 화면의 계산(`web/lib/ledger-core.ts`)은 수집기의 계산과 같다. `npm test`가 같은 데이터로 두 결과가 일치하는지 확인한다.

| 파일 | 넣는 값 |
| --- | --- |
| `collector/.env` | `SUPABASE_URL`, `SUPABASE_SECRET_KEY` |
| `web/.env.local` | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (Publishable key만. Secret key 금지) |

```powershell
cd collector
python -m ledger supabase-check     # 표 9개가 모두 OK인지
python -m ledger run --mock         # 수집 + Supabase 올리기 + 원가·비용 내려받기
cd ..\web
npm install
npm run dev                         # 로그인 화면이 나오면 Supabase 모드
```

## 인터넷에 올리기 (Cloudflare Workers 무료)

장부 화면을 `https://coupang-ledger.<계정>.workers.dev` 주소로 올린다. PC가 꺼져 있어도 휴대폰으로 볼 수 있다.

- 빌드 결과 압축 크기는 약 1.5MiB로, 무료 한도 3MiB 안에 들어간다.
- Supabase 주소와 Publishable key는 빌드에 넣지 않고 요청 때마다 읽는다. 그래서 한 번 만든 화면을 어느 Supabase에든 쓸 수 있다.
- Cloudflare에서는 대시보드 → Workers → coupang-ledger → Settings → Variables and Secrets에 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`를 넣는다. 바꾸면 다시 배포하지 않아도 바로 적용된다.
- `wrangler.jsonc`의 `keep_vars: true` 덕분에 다시 배포해도 대시보드 값이 지워지지 않는다.
- 로그인 확인(`proxy.ts`)은 Cloudflare에서 실험적 지원이다. 각 화면과 저장 기능도 로그인을 다시 확인한다.

**명령어 없이 (GitHub 연결, 설명서 2편의 방법):** Cloudflare 대시보드 → Workers & Pages → Create application → GitHub에서 이 저장소(포크)를 고르고 아래처럼 넣는다. 이후 GitHub에 바뀐 코드가 들어오면 자동으로 다시 올라간다.

| 칸 | 값 |
| --- | --- |
| Project name | `coupang-ledger` (`web/wrangler.jsonc`의 name과 같아야 함) |
| Root directory | `web` |
| Build command | `npx opennextjs-cloudflare build` |
| Deploy command | `npx opennextjs-cloudflare deploy` |

**명령어로 (개발 PC):**

```powershell
cd web
npm install
npx wrangler login      # 처음 한 번: 브라우저에서 Cloudflare 승인
npm run deploy          # 빌드 + 배포. 끝에 workers.dev 주소가 나온다
```

화면을 고친 뒤에는 `npm run deploy`만 다시 실행하면 된다.

## 트레이 프로그램 (사용자가 쓰는 것)

사용자는 명령어를 쓰지 않는다. 프로그램 하나만 켜 두면 된다.

- **켜져 있는지 보이게:** 화면 오른쪽 아래 장부 아이콘. 색으로 상태를 보여 준다.

    | 색 | 뜻 |
    | --- | --- |
    | 초록 | 정상. 할 일 없음 |
    | 파랑 | 지금 가져오는 중 |
    | 노랑 | 곧 확인 필요(키 만료 14일 전, 3시간 넘게 수집 못 함, Supabase 올리기 실패) |
    | 빨강 | 문제. 상태 창에 할 일이 쉬운 말로 나온다 |
    | 회색 | 쿠팡 키 입력 전 |

- **아이콘 클릭 → 상태 창:** 마지막·다음 수집 시각, [지금 가져오기] [장부 열기] [설정] [문제 해결 정보 복사].
  복사한 내용은 카톡으로 보내면 된다(비밀 키는 빠져 있다).
- **설정 창(명령어 대신):**
  - 쿠팡 연결: 이 PC의 IP 표시와 [복사], 키 입력, [저장하고 연결 테스트], 키 만료 D-day, 연습 → 실제 전환(연습 데이터 삭제 포함).
  - 일반: PC 켤 때 자동 실행, 바탕화면 바로가기, 수집 간격(30/60/120분), 개발자 이름, 장부 주소.
  - 서버 연결: Supabase 주소·키, 진단 파일 만들기, 데이터 폴더 열기.
- **알림:** 노랑·빨강으로 바뀔 때만 Windows 알림 한 번.
- **안전장치:** 두 번 실행해도 하나만 뜬다. 끄기 전에 "정말 끌까요?" 확인. 창을 닫아도 수집은 계속된다.
- **처음 실행:** 시작프로그램 등록(관리자 권한 불필요, 작업 관리자 → 시작 앱에서 보임)과 바탕화면 바로가기를 자동으로 만든다.

개발 PC에서 바로 켜 보기:

```powershell
cd collector
python -m pip install -r requirements-app.txt
pythonw ledger_app.pyw
```

exe 직접 만들기(보통은 GitHub Actions가 자동으로 만들어 Releases에 올린다. Windows에서):

```powershell
cd collector
python -m pip install -r requirements-app.txt pyinstaller
python build_exe.py      # → collector\dist\CoupangLedger.exe
```

exe 로 실행하면 설정과 데이터는 `%LOCALAPPDATA%\CoupangLedger` 에 저장된다(설정 창 → 서버 연결 → 데이터 폴더 열기).

## 실제 쿠팡 연결 (사용자 PC에서, 사용자가 직접)

1. 트레이 프로그램 → 설정 → 쿠팡 연결에서 IP를 [복사]해 WING에서 Open API 키를 발급한다.
2. 받은 업체코드·Access Key·Secret Key를 넣고 [저장하고 연결 테스트].
3. 연결 테스트가 성공하면 [실제 쿠팡 데이터로 바꾸기]. 연습 데이터가 지워지고 바로 수집을 시작한다.
4. 따로 확인 절차는 없다. 발주서(주문)는 공개 자료로 확인한 형식이라 바로 쌓인다.
   취소·반품·매출·지급 응답이 예상과 다르면 그 부분만 건너뛰고(아이콘 노랑), 구매자 정보를 지운 진단 파일을 자동으로 남긴다.
   사용자가 [문제 해결 정보 복사]로 보내 주면 그 안에 진단 내용이 들어 있다. 개발자는 그걸 보고 고친 exe를 보내 준다.

## 검증 상태

| 항목 | 상태 |
| --- | --- |
| 발주서 목록 경로 | 공개 자료로 확인 |
| 취소·반품, 매출내역, 지급내역 경로와 필드 | 미검증. 첫 연결 진단으로 확인 |
| 조회 기간 상한(31일로 나눠 조회) | 미검증 |
| 주정산·월정산 지급 규칙 | 가짜 데이터는 단순화(주 단위, 주말 +15일 지급) |

응답이 예상과 다를 때: 주문이면 실행 전체를 실패로 두고(빨강), 나머지는 그 부분만 건너뛴다(노랑). 키·IP·인터넷 문제는 어느 부분이든 실행 전체를 실패로 둔다.

## 다음 단계

1. 개발 PC에서 exe 만들어 직접 써 보기
2. 사용자용 설치 안내서(그림 위주)
3. 사용자 PC에서 첫 연결 진단 → 검증
