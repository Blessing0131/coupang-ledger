# 남해운송 주문 조회 API와 주문 엑셀 (개발자용 참고)

> 2026-12-14 작성. 남해운송 "주문전송 API v1.02" 매뉴얼은 **회원 로그인 뒤에만** 볼 수 있어 아직 보지 못했다(공개 문서·GitHub 사용 예도 찾지 못함).
> 그래서 아래 '아는 것'은 지금 코드와 테스트가 쓰는 칸뿐이고, 매입·재고에 필요한 수량·위안 단가 칸은 **추정**이다.
> 실제 자료를 받으면 이 문서 아래 **파일을 받으면 할 일** 순서대로 하면 끝난다(칸 이름을 고치는 곳은 두 파일뿐).

## 1. 아는 것 (지금 코드가 쓰는 칸)

- 주소: `POST https://www.namhaeunsong.net/Api/External/ApiRcv.asp`, 본문은 JSON 글자(`Content-Type: text/plain; charset=utf-8`), 다른 주소로 넘기면(redirect) 따라가지 않는다.
- 요청: `{"api_code": "EX_301", "mem_id": 회원 아이디, "mem_api_key": 회원 API 키, "order_no": 남해운송 주문번호}`. 키는 사용자 PC `.env` 에만 있다.
- 응답 결과 코드 `result_code`: `0000` 성공, `9997` 아이디·키 오류, `9994` 주문 없음, `9992` 다른 계정 주문.
- 응답 칸(코드: `collector/ledger/namhae_client.py`):

| 칸 | 뜻 | 장부 칸 |
| --- | --- | --- |
| `order_no` | 남해운송 주문번호(요청과 같아야 함) | `namhae_orders.order_no` |
| `state_nm` | 주문 상태 글자(예: 입고대기, 입고완료, 배송완료) | `namhae_orders.order_status` |
| `payment_inf.payment_mny` | 배송비(운임) 금액, 쉼표 있을 수 있음. 비어 있으면 미확정 | `shipping_amount` |
| `payment_inf.payment_yn` | 배송비 결제 `Y` 완료 · `C` · `N` 미결제 | `shipping_payment_status` |
| `pro_inf[].pro_no` | 주문 안 상품 번호(1~8자리 숫자) | `namhae_order_items.pro_no` |
| `pro_inf[].pro_code` | 상품코드(비어 있을 수 있음) | `product_code` |
| `pro_inf[].pro_nm` | 상품명 | `product_name` |
| `pro_inf[].pro_state_nm` | 상품별 상태 글자 | `product_status` |
| `pro_inf[].shop_order_no` | 쇼핑몰 주문번호 | `shop_order_no` |

- 지금까지 본 상태 글자(테스트·데모): 입고대기, 입고완료, 출고완료, 배송완료. **전체 상태 목록은 매뉴얼에서 확인해야 한다**(→ 상태 규칙 처음 값).

## 2. 모르는 것 (추정해서 '있으면 읽기'로 만든 칸)

수량·위안 단가·옵션·상품 주소·날짜가 EX_301 응답에 있는지, 있다면 칸 이름이 무엇인지 모른다.
후보 이름은 `collector/ledger/namhae_fields.py` 의 `CANDIDATES` 한 곳에 있다(앞에서부터 처음 있는 칸을 씀, 칸마다 `confirmed=False`).

| 장부 칸 | 뜻 | 후보(앞 몇 개) | 없을 때 |
| --- | --- | --- | --- |
| `quantity` | 수량 | `pro_cnt`, `pro_qty`, `pro_ea`, `qty`, `cnt` … | 매입 만들 때 사용자가 입력 ("남해운송 자료에 없어서 직접 입력") |
| `unit_price_cny` | 위안 단가 | `pro_price`, `pro_unit_price`, `unit_price`, `price` … | 사용자 입력 또는 남해운송 엑셀 |
| (합계) | 위안 합계 → 단가 = 합계 ÷ 수량, `price_from_total=true` | `pro_amt`, `pro_tot_amt`, `total_price` … | |
| `option_text` | 옵션·규격 | `pro_opt`, `pro_option`, `opt_nm` … | 비워 둠 |
| `item_url` | 상품 주소(1688·타오바오 등) | `pro_url`, `pro_link`, `goods_url` … | 비워 둠 |
| `status_changed_at` | 상품 상태가 바뀐 때 | `pro_state_dt`, `state_dt`, `upd_dt` … | 비워 둠 |
| `namhae_orders.ordered_on` | 주문일 | `order_dt`, `reg_dt`, `order_date` … | 매입일 기본값을 오늘로 |

- 이 칸들은 모두 **없어도 실패하지 않는다**. 있는데 형식이 이상하면(수량이 글자, 단가가 음수 등) 그 칸만 비우고 칸 이름을 `unread_fields` 에 남긴다(값은 남기지 않음).
- 읽는 규칙: 수량 1~1,000,000 정수(쉼표 허용), 단가 0 이상 소수 넷째 자리까지, 주소는 `http(s)://`, 날짜는 `2026-12-01`·`20261201`·`2026.12.01 13:05` 모양(한국 시각으로 봄).
- 남해운송 **엑셀대량등록 양식**과 **주문 엑셀**의 칸 이름도 모른다. 화면의 '남해운송 엑셀 올리기'가 읽는 머리글 후보는 `web/lib/namhae-format.ts` 의 `NAMHAE_EXCEL_FIELDS` 한 곳에 있다(개발자 검토 모드의 샘플 엑셀도 이 머리글로 만든다, **추정 형식**).

## 3. 개인정보 규칙

- 저장도 출력도 하지 않는 칸: 받는 사람 이름(`cons_nm_kr`·`cons_nm_en`), 주소·우편번호, 전화·휴대폰, 메일, 개인통관고유부호(`pccc`), **송장번호(`trk_no`)**, 주문 대화(`chat_inf`), 남해운송 오류 글(`result_msg`).
  막는 목록과 글자 규칙은 `namhae_fields.py` 의 `PRIVATE_KEYS`·`PRIVATE_PATTERN`(cons_·rcv·receiver·addr·zip·tel·phone·hp·mail·contact·pccc·customs·trk·chat·memo·…·사람 이름 칸).
- **모르는 칸은 저장하지 않는다.** 장부에는 위 표의 칸만 들어간다(Supabase 표에도 그 칸만 있다, `supabase/namhae_stock.sql`).
- 엑셀도 같다: 수취인·연락처·주소·통관부호·메일 같은 머리글(`namhae-format.ts` 의 `PRIVATE_HEADER`)의 칸은 읽지 않고, 화면에 값을 보여 주지도 않는다(머리글 이름만 "읽지 않은 칸"으로 보여 줌). 엑셀 원본은 장부 서버로 보내지 않는다(브라우저에서 읽고 매입 줄만 저장).
- 점검 도구(`namhae-inspect`)는 개인정보 칸 값을 `값 숨김(개인정보)`로, 모르는 칸의 글자 값은 모양(글자 수, 전화번호·메일처럼 보이는지)으로만 보여 준다. 이 문서에는 상품명·주문번호·상품 주소도 모양만 적는다.

## 4. 장부에서 쓰는 곳

| 하는 일 | 화면·코드 |
| --- | --- |
| 남해운송 주문으로 매입 만들기(수량·단가가 있으면 미리 채움, 없으면 직접 입력) | `/purchases#namhae`, `web/app/purchases/NamhaePurchase.tsx`, `namhae-actions.ts` |
| 남해운송 엑셀 올리기(수량·단가가 API에 없을 때) | 같은 화면, `web/lib/namhae-format.ts` `parseNamhaeSheet` |
| 남해운송 상품 ↔ 재고 상품 연결("다음에도 이 상품으로 연결") | `namhae_product_links` |
| 남해운송 상태로 옮기기 제안(한 번에 하나씩 눌러서, 자동으로 옮기지 않음) | `/inventory#namhae-moves`, `web/lib/namhae-stock.ts` `moveSuggestions`, 규칙 `namhae_status_rules`(`/inventory#namhae-rules`) |
| 알림 | `web/lib/attention.ts`: 매입으로 만들지 않은 남해운송 주문, 재고 상품과 연결 안 된 남해운송 상품, 남해운송 상태에 맞춰 옮길 재고 |

상태 → 재고 위치 처음 값(모두 **추정**, `guessed=true`, 화면에 '추정' 표시): 주문접수·결제·구매·입고대기 → 주문 완료, 입고완료·검수완료·포장완료·출고대기 → 중국 창고, 출고완료·발송·배송중·통관 → 운송 중, 국내입고·배송완료 → 국내 도착(국내 창고 또는 로켓그로스를 사용자가 고름), 취소 → 옮기지 않음.

## 5. 사용자에게 받을 자료 (쉬운 말로 보낼 내용)

> 남해운송 자료를 장부에 자동으로 넣으려고 해요. 아래 세 가지 중 있는 것만 보내 주세요.
>
> 1. **남해운송 API 매뉴얼 PDF** — 남해운송 마이페이지 → API연동 화면에서 내려받는 '주문전송 API' 설명서. 그대로 보내 주시면 돼요(개인정보 없음).
> 2. **실제 주문 조회 결과 1건** — 장부 PC 프로그램 → 설정 → **남해운송** 탭에서 주문번호를 하나 넣고 **[개발자에게 보낼 응답 점검 복사]**를 누른 뒤, 복사된 글을 그대로 붙여 보내 주세요. 받는 사람 이름·주소·전화번호·통관번호·송장번호는 자동으로 가려져요.
>    (남해운송 응답 글(JSON)을 직접 보내실 때는 **보내기 전에** `cons_`로 시작하는 줄(받는 사람 이름·주소·전화), `pccc`(통관번호), `trk_no`(송장번호), `chat`(대화) 줄의 값을 `"지움"`으로 바꿔 주세요.)
> 3. **남해운송 엑셀** — 엑셀대량등록 양식(빈 양식) 1개와, 최근 주문을 내려받은 엑셀 1개. 주문 엑셀은 받는 사람 이름·연락처·주소·통관번호 **칸을 통째로 지우고** 보내 주세요(상품명·옵션·수량·단가 칸은 남겨 주세요).

## 6. 파일을 받으면 할 일 (개발자)

1. **응답 JSON** → `cd collector && python -m ledger namhae-inspect --file 받은파일.json` (사용자가 설정 창 '응답 점검 복사' 글을 보냈으면 그 글을 그대로 보고 2번으로. 개발자 PC에 키가 있으면 `--order 주문번호`)
   - 칸마다 형식·예시(개인정보는 가림)와 맞은 후보가 나오고, 이 문서 7절이 새로 써진다. `!` 경고(막는 목록에 없는데 전화번호·메일처럼 보이는 칸)가 있으면 그 칸을 `namhae_fields.py` 의 `PRIVATE_KEYS` 에 더한다.
   - 받은 파일은 저장소에 넣지 않는다(테스트용은 값을 모두 가짜로 바꿔 `collector/tests/fixtures/` 에).
2. **칸 이름 고치기**: `collector/ledger/namhae_fields.py` 의 `CANDIDATES` 에서 맞는 칸을 후보 맨 앞에 두고 `confirmed=True`. 엑셀은 `web/lib/namhae-format.ts` 의 `NAMHAE_EXCEL_FIELDS` 머리글 후보와 `confirmed`, 샘플 머리글(`NAMHAE_SAMPLE_HEADERS`)을 실제 양식대로. 매뉴얼 PDF만 있으면 PDF의 칸 이름으로 같은 일을 한다.
   - 단가가 원화이거나 합계만 있으면 `unit_price_cny`/합계 후보를 옮기고, 원화면 매입 화면 문구도 확인.
3. **테스트**: `cd collector && python -m pytest -q tests`, `cd web && npm run typecheck && npm test`. 실제 칸 이름으로 `tests/fixtures/namhae_ex301_sample.json`(가짜 값)과 `web/tests/namhae.test.ts` 의 엑셀 예시를 맞춘다.
4. **상태 규칙 처음 값**: 매뉴얼의 상태 목록으로 `supabase/namhae_stock.sql` 의 `insert into public.namhae_status_rules` 를 고친다(이미 설치한 장부는 사용자가 재고 화면 '남해운송 상태 → 재고 위치'에서 고치거나, 개발자가 새 상태만 더하는 `insert … on conflict do nothing` 을 안내).
5. **데모 확인**: `cd web && npm run demo` → `/lab/dev` '남해운송 주문 → 매입·재고' 단계(주문으로 매입 만들기, 엑셀 올리기, 옮기기 제안). 데모 자료는 `web/demo/seed.ts` 의 `namhaeItems`.
6. 이 문서 2절 표의 '추정'을 '확인'으로 바꾸고 ROADMAP 단계 4 '대조 기록'에 날짜를 적는다.

## 7. 실제 응답에서 확인한 필드

`python -m ledger namhae-inspect` 가 아래 표시 사이를 새로 쓴다(손으로 고치지 않는다). 공개 저장소라 숫자·상태·날짜만 값을 적고 나머지는 모양만 적는다.

<!-- namhae-inspect:start (python -m ledger namhae-inspect 가 이 사이를 새로 씀) -->
아직 실제 응답을 점검하지 않았다. 모든 칸이 **추정**(`CONFIRMED=False`)이다.
<!-- namhae-inspect:end -->
