-- 로켓그로스 정산 리포트(Wing 판매 수수료 리포트, 입출고비/배송비 리포트)에서 올린 줄.
-- 옵션별 실제 판매수수료율과 개당 물류비를 확인하는 데 쓴다(개발 중 메뉴 /lab/rg-settlement).
-- schema.sql 다음에 Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 안전하다.
-- 구매자 이름·주소·전화번호는 저장하지 않는다(리포트에도 없음). 주문ID·배송ID만 둔다.
begin;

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

create index if not exists rg_settlement_lines_recognized on public.rg_settlement_lines (recognized_on, vendor_item_id);
create index if not exists rg_settlement_lines_uploaded on public.rg_settlement_lines (uploaded_at desc);

alter table public.rg_settlement_lines enable row level security;

grant select, insert, update, delete on public.rg_settlement_lines to service_role;
grant select, insert, update, delete on public.rg_settlement_lines to authenticated;

drop policy if exists "signed-in users" on public.rg_settlement_lines;
create policy "signed-in users" on public.rg_settlement_lines for all to authenticated using (true) with check (true);

commit;
