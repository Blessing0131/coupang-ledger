-- 옵션별 판매비용(수수료율·물류비·포장비).
-- schema.sql 다음에 Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 안전하다.
begin;

-- 쿠팡 매출내역 API가 알려 준 옵션별 판매수수료율(%, 부가세 별도). PC 수집기가 올린다.
create table if not exists public.option_fee_rates (
    vendor_item_id   text not null check (vendor_item_id ~ '^[0-9]{1,30}$'),
    fee_pct          numeric(6,2) not null check (fee_pct between 0 and 100),
    first_seen       date not null,
    last_seen        date not null check (last_seen >= first_seen),
    source           text not null check (source in ('api', 'mock')),
    updated_at       timestamptz not null,
    primary key (vendor_item_id, fee_pct, source)
);

-- 사용자가 장부 화면에서 입력·수정하는 옵션별 판매비용. 적용 시작일마다 한 줄.
-- fee_pct 가 비어 있으면 쿠팡 매출내역의 수수료율을 쓴다.
-- logistics_won: 개당 물류비(로켓그로스 입출고비+배송비, 판매자배송은 택배비). 비어 있으면 '마진 계산 대기'.
create table if not exists public.option_cost_rules (
    vendor_item_id   text not null check (vendor_item_id ~ '^[0-9]{1,30}$'),
    effective_from   date not null,
    fee_pct          numeric(6,2) check (fee_pct between 0 and 100),
    logistics_won    bigint check (logistics_won >= 0),
    packing_won      bigint not null default 0 check (packing_won >= 0),
    vat_excluded     boolean not null default true,
    memo             text check (char_length(memo) <= 200),
    saved_at         timestamptz not null default now(),
    primary key (vendor_item_id, effective_from)
);

create index if not exists option_fee_rates_option on public.option_fee_rates (vendor_item_id, last_seen desc);

alter table public.option_fee_rates enable row level security;
alter table public.option_cost_rules enable row level security;

grant select, insert, update, delete on public.option_fee_rates, public.option_cost_rules to service_role;
grant select on public.option_fee_rates to authenticated;
grant select, insert, update, delete on public.option_cost_rules to authenticated;

drop policy if exists "signed-in read" on public.option_fee_rates;
create policy "signed-in read" on public.option_fee_rates for select to authenticated using (true);
drop policy if exists "signed-in users" on public.option_cost_rules;
create policy "signed-in users" on public.option_cost_rules for all to authenticated using (true) with check (true);

commit;
