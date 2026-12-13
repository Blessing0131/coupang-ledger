-- 남해운송 자료 → 매입·재고 연결.
-- 실행 순서: README의 SQL 실행 순서 맨 끝(schema.sql·inventory.sql 다음). 여러 번 실행해도 안전하다.
--
-- 1. 남해운송 주문 상품에 수량·위안 단가·옵션·상품 주소·상태가 바뀐 때 칸(응답에 있을 때만 PC 수집기가 채움, 칸 이름은 추정:
--    collector/ledger/namhae_fields.py). 받는 사람 이름·주소·전화·통관부호·송장번호 칸은 만들지 않는다.
-- 2. 남해운송 상품 ↔ 재고 상품(SKU) 연결(namhae_product_links): '다음에도 이 상품으로 연결'.
-- 3. 남해운송 상태 → 재고 위치 규칙(namhae_status_rules): 재고 화면의 '남해운송 상태로 옮기기 제안'. 처음 값은 추정이고 사용자가 고친다.
-- 4. 매입 줄이 어느 남해운송 상품에서 왔고 수량·단가가 어디서 왔는지(namhae_purchase_lines).
begin;

-- ---------------------------------------------------------------------------
-- 1. 수집기가 올리는 새 칸 (모두 비어 있을 수 있음)
-- ---------------------------------------------------------------------------
alter table public.namhae_order_items add column if not exists quantity integer check (quantity between 1 and 1000000);
alter table public.namhae_order_items add column if not exists unit_price_cny numeric(14,4) check (unit_price_cny >= 0);
-- true: 남해운송 자료에 단가가 없어 합계 ÷ 수량으로 만든 단가
alter table public.namhae_order_items add column if not exists price_from_total boolean;
alter table public.namhae_order_items add column if not exists option_text text check (char_length(option_text) <= 200);
alter table public.namhae_order_items add column if not exists item_url text check (char_length(item_url) <= 500);
alter table public.namhae_order_items add column if not exists status_changed_at timestamptz;
alter table public.namhae_orders add column if not exists ordered_on date;
alter table public.namhae_orders add column if not exists status_changed_at timestamptz;
-- 매입으로 만들지 않을 주문(이미 손으로 넣었거나 샘플 주문). 화면에서만 바꾼다(수집기는 이 칸을 보내지 않음).
alter table public.namhae_orders add column if not exists purchase_skipped boolean not null default false;

grant update (purchase_skipped) on public.namhae_orders to authenticated;
drop policy if exists "signed-in skip" on public.namhae_orders;
create policy "signed-in skip" on public.namhae_orders for update to authenticated using (true) with check (true);

-- ---------------------------------------------------------------------------
-- 2. 남해운송 상품 ↔ 재고 상품
--    product_code: 남해운송 상품코드(pro_code). 상품코드가 비어 있으면 'url:상품 주소' 또는 '상품명:상품명'(web/lib/namhae-format.ts namhaeProductKey).
-- ---------------------------------------------------------------------------
create table if not exists public.namhae_product_links (
    product_code text primary key check (char_length(product_code) between 1 and 520),
    sku          text not null references public.stock_products,
    memo         text check (char_length(memo) <= 200),
    updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 3. 남해운송 상태 → 재고 위치
--    location: 이 상태면 재고가 있어야 할 곳. 비어 있으면 옮기기 제안을 하지 않는다.
--    'domestic'(국내 도착)이면 화면에서 국내 창고·로켓그로스 중 사용자가 고른다.
--    guessed: 처음 넣은 추정 값(매뉴얼 상태 목록으로 아직 확인 안 함). 사용자가 고치면 false.
-- ---------------------------------------------------------------------------
create table if not exists public.namhae_status_rules (
    status_text  text primary key check (char_length(btrim(status_text)) between 1 and 50),
    location     text check (location in ('ordered', 'china', 'transit', 'domestic', 'growth')),
    kind         text not null default 'transfer' check (kind in ('transfer')),
    guessed      boolean not null default false,
    memo         text check (char_length(memo) <= 200),
    updated_at   timestamptz not null default now()
);

insert into public.namhae_status_rules (status_text, location, guessed, memo) values
    ('주문접수', 'ordered', true, '추정'), ('결제대기', 'ordered', true, '추정'), ('결제완료', 'ordered', true, '추정'),
    ('구매대기', 'ordered', true, '추정'), ('구매완료', 'ordered', true, '추정'), ('입고대기', 'ordered', true, '추정'),
    ('입고완료', 'china', true, '추정: 중국 창고에 도착'), ('검수완료', 'china', true, '추정'), ('포장완료', 'china', true, '추정'),
    ('출고대기', 'china', true, '추정'),
    ('출고완료', 'transit', true, '추정: 중국에서 보냄'), ('발송', 'transit', true, '추정'), ('발송완료', 'transit', true, '추정'),
    ('해외배송중', 'transit', true, '추정'), ('배송중', 'transit', true, '추정'), ('통관중', 'transit', true, '추정'),
    ('통관완료', 'transit', true, '추정'), ('국내배송중', 'transit', true, '추정'),
    ('국내입고', 'domestic', true, '추정: 국내 도착(로켓그로스로 보낸 것은 화면에서 로켓그로스를 고름)'),
    ('배송완료', 'domestic', true, '추정: 국내 도착(로켓그로스로 보낸 것은 화면에서 로켓그로스를 고름)'),
    ('취소', null, true, '추정: 옮기지 않음')
on conflict (status_text) do nothing;

-- ---------------------------------------------------------------------------
-- 4. 매입 줄의 출처. line_no 는 stock_lots.line_no 와 같다(stock_create_purchase 의 줄 순서).
--    quantity_from / price_from: namhae(남해운송 조회) · namhae_total(남해운송 합계 ÷ 수량) · excel · excel_total · typed(직접 입력)
-- ---------------------------------------------------------------------------
create table if not exists public.namhae_purchase_lines (
    purchase_id   uuid not null references public.purchase_orders,
    line_no       integer not null check (line_no between 1 and 60),
    order_no      text check (char_length(order_no) <= 30),
    pro_no        text check (char_length(pro_no) <= 20),
    product_code  text check (char_length(product_code) <= 520),
    quantity_from text not null check (quantity_from in ('namhae', 'excel', 'typed')),
    price_from    text not null check (price_from in ('namhae', 'namhae_total', 'excel', 'excel_total', 'typed')),
    created_at    timestamptz not null default now(),
    primary key (purchase_id, line_no)
);

do $$
declare table_name text;
begin
    foreach table_name in array array['namhae_product_links', 'namhae_status_rules', 'namhae_purchase_lines']
    loop
        execute format('alter table public.%I enable row level security', table_name);
        execute format('grant select, insert, update, delete on public.%I to service_role', table_name);
        execute format('grant select, insert, update, delete on public.%I to authenticated', table_name);
        execute format('drop policy if exists "signed-in users" on public.%I', table_name);
        execute format('create policy "signed-in users" on public.%I for all to authenticated using (true) with check (true)', table_name);
    end loop;
end $$;

commit;
