-- 광고센터 일별 상세 보고서(매출성장 광고 ads_pa / 신규 구매 고객 확보 광고 ads_nca)와
-- 광고집행 옵션별 광고비(ads_products_pa / ads_products_nca)를 저장할 수 있게 한다.
-- daily_reports.sql 다음에 Supabase SQL Editor에서 실행한다. 여러 번 실행해도 안전하다.
-- (daily_reports.sql을 최신으로 다시 실행했다면 같은 내용이 이미 들어 있다.)
begin;

-- [공통 시작] daily_reports.sql · daily_reports_order_sources.sql · daily_reports_ads_products.sql 에 똑같이 들어 있다.
-- 어느 파일을 어떤 순서로 다시 실행해도 같은(모든 종류를 허용하는) 규칙이 되도록 한다. 고칠 때는 세 파일을 함께 고친다.
-- sales_items 배열의 amount 합계(원). 광고 상품별 줄의 amount가 상품별 합계와 같은지 확인하는 데 쓴다.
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
    -- 날짜별 광고비: 예전 화면 CSV(ads_growth), 엑셀 보관값(ads_archive),
    -- 광고센터 일별 보고서의 매출성장 광고(ads_pa)·신규 구매 고객 확보 광고(ads_nca) 합계
    or (source in ('ads_growth', 'ads_archive', 'ads_pa', 'ads_nca') and quantity is null and sales_items is null
        and amount >= 0 and amount = trunc(amount))
    or (source = 'ads_archive_month' and extract(day from report_date) = 1 and quantity is null
        and sales_items is null and amount >= 0)
    -- 광고집행 옵션별 광고비(ads_products는 예전 이름, 지금은 쓰지 않음): 수량 없음, 상품 배열, 금액 = 상품별 합계
    or (source in ('ads_products', 'ads_products_pa', 'ads_products_nca') and quantity is null and sales_items is not null
        and jsonb_typeof(sales_items) = 'array' and amount >= 0 and amount = trunc(amount)
        and amount = public.daily_report_items_total(sales_items))
);
-- [공통 끝]

commit;
