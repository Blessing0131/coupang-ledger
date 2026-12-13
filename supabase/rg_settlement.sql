-- 로켓그로스 정산 리포트(Wing 판매 수수료 리포트, 입출고비/배송비 리포트)에서 올린 줄.
-- 옵션별 실제 판매수수료율과 개당 물류비를 확인하는 데 쓴다(개발 중 메뉴 /lab/rg-settlement).
-- schema.sql 다음에 Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 안전하다.
-- 구매자 이름·주소·전화번호는 저장하지 않는다(리포트에도 없음). 주문ID·배송ID만 둔다.
begin;

-- 파일 하나를 올린 기록. 예상 줄 수(expected_lines)와 저장된 줄 수(saved_lines)가 다르면 화면에 '일부만 저장됨'.
-- 같은 종류·같은 정산주기(종료일)·같은 파일 내용(file_hash)을 다시 올리면 예전 기록을 지우고(줄도 함께 지워짐) 새로 넣는다.
create table if not exists public.rg_settlement_uploads (
    upload_id          uuid primary key default gen_random_uuid(),
    report_kind        text not null check (report_kind in ('fee', 'warehousing_shipping')),
    cycle_end          date,
    file_hash          text not null check (file_hash ~ '^[0-9a-f]{64}$'),
    file_name          text not null default '' check (char_length(file_name) <= 200),
    expected_lines     integer not null check (expected_lines between 1 and 100000),
    saved_lines        integer not null default 0 check (saved_lines >= 0),
    -- 읽지 못한 줄(필수 숫자 칸이 비었거나 '-' 등)과 그 줄이 있던 옵션. 이 옵션은 판매비용 추천값을 만들지 않는다.
    skipped_lines      integer not null default 0 check (skipped_lines >= 0),
    incomplete_options text[] not null default '{}',
    uploaded_at        timestamptz not null default now()
);

create table if not exists public.rg_settlement_lines (
    report_type      text not null check (report_type in ('fee', 'warehousing', 'shipping')),
    order_id         text not null check (order_id ~ '^[0-9]{0,30}$'),
    shipment_id      text not null default '' check (shipment_id ~ '^[0-9]{0,30}$'),
    vendor_item_id   text not null check (vendor_item_id ~ '^[0-9]{1,30}$'),
    transaction_type text not null check (char_length(transaction_type) between 1 and 50),
    recognized_on    date not null,
    -- 같은 파일에서 위 칸이 모두 같은 줄의 순번. 같은 리포트를 다시 올리면 같은 줄을 덮어쓴다.
    seq              integer not null default 0 check (seq between 0 and 9999),
    settlement_type  text check (char_length(settlement_type) <= 20),
    product_name     text not null default '' check (char_length(product_name) <= 500),
    option_name      text not null default '' check (char_length(option_name) <= 500),
    -- 정산취소 줄은 음수
    quantity         integer not null,
    -- 판매 수수료 리포트: 판매액(A*B), 판매수수료+VAT, 그중 VAT
    sales_amount     bigint,
    fee_won          bigint,
    fee_vat_won      bigint,
    -- 입출고비/배송비 리포트: 발생비용(A) - 할인가(B) + 추가비용 (가정, 부가세 별도로 봄)
    cost_won         bigint,
    size_tier        text check (char_length(size_tier) <= 20),
    cycle_end        date,
    uploaded_at      timestamptz not null default now(),
    primary key (report_type, order_id, shipment_id, vendor_item_id, transaction_type, recognized_on, seq),
    constraint rg_settlement_lines_amounts check (
        (report_type = 'fee' and sales_amount is not null and fee_won is not null and fee_vat_won is not null and cost_won is null)
        or (report_type in ('warehousing', 'shipping') and sales_amount is null and fee_won is null
            and fee_vat_won is null and cost_won is not null)
    )
);

alter table public.rg_settlement_lines add column if not exists upload_id uuid
    references public.rg_settlement_uploads (upload_id) on delete cascade;

create index if not exists rg_settlement_lines_upload on public.rg_settlement_lines (upload_id);
create index if not exists rg_settlement_uploads_same_file on public.rg_settlement_uploads (report_kind, file_hash, cycle_end);
create index if not exists rg_settlement_lines_recognized on public.rg_settlement_lines (recognized_on, vendor_item_id);
create index if not exists rg_settlement_lines_uploaded on public.rg_settlement_lines (uploaded_at desc);

alter table public.rg_settlement_lines enable row level security;
alter table public.rg_settlement_uploads enable row level security;

grant select, insert, update, delete on public.rg_settlement_lines, public.rg_settlement_uploads to service_role;
grant select, insert, update, delete on public.rg_settlement_lines, public.rg_settlement_uploads to authenticated;

drop policy if exists "signed-in users" on public.rg_settlement_lines;
create policy "signed-in users" on public.rg_settlement_lines for all to authenticated using (true) with check (true);
drop policy if exists "signed-in users" on public.rg_settlement_uploads;
create policy "signed-in users" on public.rg_settlement_uploads for all to authenticated using (true) with check (true);

commit;
