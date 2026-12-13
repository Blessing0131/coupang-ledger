-- 광고센터 상세 보고서의 '광고한 상품별 광고비'(daily_reports.source = 'ads_products')를 저장할 수 있게 한다.
-- daily_reports.sql(새 설치) 또는 daily_reports_order_sources.sql(기존 장부) 다음에
-- Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 안전하다.
begin;

-- sales_items 배열의 amount 합계(원). ads_products 줄의 amount가 상품별 합계와 같은지 확인하는 데 쓴다.
create or replace function public.daily_report_items_total(items jsonb) returns numeric
    language sql immutable
    set search_path = ''
as $$
    select coalesce(sum((item ->> 'amount')::numeric), 0)
    from jsonb_array_elements(case when jsonb_typeof(items) = 'array' then items else '[]'::jsonb end) as item
$$;

alter table public.daily_reports drop constraint if exists daily_reports_source_check;
alter table public.daily_reports add constraint daily_reports_source_check check (
    (source in ('wing_products', 'wing_seller', 'wing_growth') and quantity is not null and sales_items is not null
        and jsonb_typeof(sales_items) = 'array' and amount = trunc(amount))
    or (source = 'wing_summary' and quantity is not null and sales_items is null and amount = trunc(amount))
    or (source in ('ads_growth', 'ads_archive') and quantity is null and sales_items is null
        and amount >= 0 and amount = trunc(amount))
    or (source = 'ads_archive_month' and extract(day from report_date) = 1 and quantity is null
        and sales_items is null and amount >= 0)
    -- 광고집행 옵션별 광고비: 수량 없음, 상품 배열, 금액 = 상품별 광고비 합계
    or (source = 'ads_products' and quantity is null and sales_items is not null
        and jsonb_typeof(sales_items) = 'array' and amount >= 0 and amount = trunc(amount)
        and amount = public.daily_report_items_total(sales_items))
);

commit;
