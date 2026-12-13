-- 원가 기준(확정 매입 이동평균), 일별 위안 환율, 로켓그로스 등급.
-- 실행 순서: schema.sql → inventory.sql → selling_costs.sql → 이 파일. 여러 번 실행해도 안전하다.
begin;

-- ---------------------------------------------------------------------------
-- 1. 옵션 등급(반품 재판매 상품: 새상품·최상·상·중·하). 같은 재고 상품(SKU)을 여러 등급 옵션이 나눠 쓴다.
-- ---------------------------------------------------------------------------
alter table public.stock_options add column if not exists grade text not null default 'new'
    check (grade in ('new', 'best', 'good', 'fair', 'poor'));

-- 옵션 연결 저장(등급 포함). 판매비용은 option_cost_rules(판매비용 화면)에서 따로 넣으므로 여기서는 건드리지 않는다.
-- 예전 stock_save_option 도 그대로 둔다(등급은 바꾸지 않음).
create or replace function public.stock_link_option(p_id text, p_sku text, p_channel text, p_price bigint, p_grade text)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.stock_write_lock();
    insert into public.stock_options (vendor_item_id, sku, channel, sale_price_won, grade)
    values (p_id, p_sku, p_channel, p_price, coalesce(p_grade, 'new'))
    on conflict (vendor_item_id) do update set sku = excluded.sku, channel = excluded.channel,
        sale_price_won = excluded.sale_price_won, grade = excluded.grade;
end;
$$;
revoke all on function public.stock_link_option(text,text,text,bigint,text) from public, anon, authenticated;
grant execute on function public.stock_link_option(text,text,text,bigint,text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. 재고 화면에 넣었던 비교용 비용(stock_options.platform_fee_pct, selling_cost_won)을 판매비용 이력의 첫 줄로 옮긴다.
--    판매비용 이력이 하나도 없는 옵션만 옮긴다(사용자가 판매비용 화면에서 넣은 값을 덮지 않는다).
--    두 값이 모두 0이면 입력 화면의 기본값일 가능성이 커서 옮기지 않는다(0원으로 계산하지 않기 위해).
--    한쪽만 0이면 그 칸은 비워 둔다: 수수료율 → 쿠팡 자료, 물류비 → '입력 필요'.
--    옛 열은 한동안 남겨 둔다. 화면은 option_cost_rules 만 읽는다.
-- ---------------------------------------------------------------------------
insert into public.option_cost_rules (vendor_item_id, effective_from, fee_pct, logistics_won, packing_won, vat_excluded, memo)
select o.vendor_item_id, date '2000-01-01', nullif(round(o.platform_fee_pct, 2), 0), nullif(o.selling_cost_won, 0), 0, false,
       '재고 화면의 비교용 비용에서 옮김'
from public.stock_options o
where (o.platform_fee_pct <> 0 or o.selling_cost_won <> 0)
  and not exists (select 1 from public.option_cost_rules r where r.vendor_item_id = o.vendor_item_id)
on conflict (vendor_item_id, effective_from) do nothing;

-- ---------------------------------------------------------------------------
-- 3. SKU별 개당 원가(확정 매입 이동평균, ROADMAP D2).
--    원가를 확정한 날(서울 날짜)마다 한 줄: 그날까지 확정된 모든 매입 묶음(lot)의 입고원가 합 ÷ 수량 합.
--    그날 이후 판매에 적용한다. 확정한 원가는 환율을 바꿔도 변하지 않는다(매입 자체의 실제 환율을 쓰므로).
--    latest_*: 그날까지 확정된 가장 최근 매입 묶음. '오늘 환율 기준 원가'(위안 단가 × 그날 환율 + 개당 수수료 + 개당 운임·기타)에 쓴다.
-- ---------------------------------------------------------------------------
create or replace view public.sku_unit_costs with (security_invoker = true) as
with lots as (
    select l.sku, (p.finalized_at at time zone 'Asia/Seoul')::date as effective_from, p.finalized_at, p.purchased_on,
           p.actual_rate, l.line_no, l.quantity, l.landed_won, l.unit_cny, l.purchase_fee_won, l.freight_won, l.other_won
    from public.stock_lots l join public.purchase_orders p on p.id = l.purchase_id
    where p.finalized_at is not null and l.landed_won is not null
), days as (
    select sku, effective_from, sum(quantity) as day_quantity, sum(landed_won) as day_landed, count(*) as day_lots
    from lots group by sku, effective_from
), running as (
    select sku, effective_from,
           sum(day_quantity) over w as total_quantity,
           sum(day_landed) over w as total_landed_won,
           sum(day_lots) over w as lot_count
    from days
    window w as (partition by sku order by effective_from rows unbounded preceding)
)
select r.sku, r.effective_from, r.total_quantity::bigint as total_quantity, r.total_landed_won::bigint as total_landed_won,
       r.lot_count::integer as lot_count,
       round(r.total_landed_won::numeric / r.total_quantity, 2) as unit_cost_won,
       latest.unit_cny as latest_unit_cny,
       round(latest.purchase_fee_won::numeric / latest.quantity, 2) as latest_fee_per_unit,
       round((latest.freight_won + latest.other_won)::numeric / latest.quantity, 2) as latest_freight_per_unit,
       latest.actual_rate as latest_purchase_rate,
       latest.purchased_on as latest_purchased_on
from running r
cross join lateral (
    select x.* from lots x
    where x.sku = r.sku and x.effective_from <= r.effective_from
    order by x.finalized_at desc, x.purchased_on desc, x.line_no desc
    limit 1
) latest;

-- ---------------------------------------------------------------------------
-- 4. 일별 위안 환율(원/위안).
--    market: PC 수집기가 매일 가져오는 시장 환율(service_role 만 쓴다).
--    manual: 사용자가 장부 화면에서 확인하고 고친 값. 수집기는 source='market' 줄만 덮어쓰므로 절대 지워지지 않는다.
--    provider: 시장 환율을 어디서 받았는지(frankfurter, 연습용 mock). 직접 입력은 비워 둔다.
-- ---------------------------------------------------------------------------
create table if not exists public.fx_daily (
    day          date not null,
    source       text not null check (source in ('market', 'manual')),
    krw_per_cny  numeric(12,4) not null check (krw_per_cny > 0),
    provider     text check (char_length(provider) <= 40),
    memo         text check (char_length(memo) <= 200),
    saved_at     timestamptz not null default now(),
    primary key (day, source)
);

alter table public.fx_daily enable row level security;
revoke all on public.fx_daily from anon, authenticated;
grant select, insert, update, delete on public.fx_daily to service_role;
grant select, insert, update, delete on public.fx_daily to authenticated;

drop policy if exists "signed-in read" on public.fx_daily;
create policy "signed-in read" on public.fx_daily for select to authenticated using (true);
drop policy if exists "signed-in manual insert" on public.fx_daily;
create policy "signed-in manual insert" on public.fx_daily for insert to authenticated with check (source = 'manual');
drop policy if exists "signed-in manual update" on public.fx_daily;
create policy "signed-in manual update" on public.fx_daily for update to authenticated
    using (source = 'manual') with check (source = 'manual');
drop policy if exists "signed-in manual delete" on public.fx_daily;
create policy "signed-in manual delete" on public.fx_daily for delete to authenticated using (source = 'manual');

-- ---------------------------------------------------------------------------
-- 5. 그날 적용 환율과 출처. 우선순위: 직접 입력(manual) > 남해운송 주간 적용환율(weekly) > 시장 환율(market).
--    시장 환율이 없는 날(주말·공휴일)은 7일 안의 가장 가까운 이전 시장 환율을 쓴다.
--    화면 계산(web/lib/unit-cost.ts 의 appliedRate)과 같은 규칙이다.
-- ---------------------------------------------------------------------------
create or replace function public.fx_applied_rates(p_from date, p_to date)
returns table (day date, krw_per_cny numeric, rate_source text, rate_day date)
language sql stable security invoker set search_path = '' as $$
    select d.day,
           coalesce(m.krw_per_cny, w.krw_per_cny, k.krw_per_cny),
           case when m.day is not null then 'manual' when w.valid_from is not null then 'weekly'
                when k.day is not null then 'market' end,
           coalesce(m.day, w.valid_from, k.day)
    from (select g::date as day from generate_series(p_from, least(p_to, p_from + 400), interval '1 day') as g) d
    left join public.fx_daily m on m.day = d.day and m.source = 'manual'
    left join lateral (
        select wr.valid_from, wr.krw_per_cny from public.weekly_exchange_rates wr
        where d.day between wr.valid_from and wr.valid_to order by wr.valid_from desc limit 1
    ) w on true
    left join lateral (
        select f.day, f.krw_per_cny from public.fx_daily f
        where f.source = 'market' and f.day <= d.day and f.day > d.day - 7
        order by f.day desc limit 1
    ) k on true
    order by d.day;
$$;
revoke all on function public.fx_applied_rates(date, date) from public, anon, authenticated;
grant execute on function public.fx_applied_rates(date, date) to authenticated, service_role;

revoke all on public.sku_unit_costs from anon, authenticated;
grant select on public.sku_unit_costs to authenticated, service_role;

commit;
