-- 매달 나가는 돈(보험료·대출이자 같은 고정지출)을 한 번 등록해 두면 월 손익에 달마다 자동으로 넣는다.
-- schema.sql 다음(README의 SQL 실행 순서 맨 끝)에 Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 안전하다.
--
-- 계산 규칙(web/lib/profit.ts):
-- - start_month 부터 end_month 까지(비어 있으면 계속) 그 달 월 손익에 amount 를 넣는다.
-- - 그 달에 비용 입력(expenses)으로 같은 항목(category)·같은 이름(memo = name)을 넣었으면 직접 넣은 금액을 쓴다.
-- - day_of_month 는 '매달 며칠'에 나가는지 보여 주기만 한다(계산에는 쓰지 않음).
begin;

create table if not exists public.recurring_expenses (
    id             bigint generated always as identity primary key,
    category       text not null check (char_length(category) between 1 and 30),
    name           text not null check (char_length(btrim(name)) between 1 and 100),
    amount         bigint not null check (amount > 0),
    start_month    text not null check (start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    end_month      text check (end_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    day_of_month   smallint check (day_of_month between 1 and 31),
    memo           text check (char_length(memo) <= 200),
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now(),
    check (end_month is null or end_month >= start_month)
);

alter table public.recurring_expenses enable row level security;

grant select, insert, update, delete on public.recurring_expenses to service_role;
grant select, insert, update, delete on public.recurring_expenses to authenticated;
grant usage, select on all sequences in schema public to authenticated;

drop policy if exists "signed-in users" on public.recurring_expenses;
create policy "signed-in users" on public.recurring_expenses for all to authenticated using (true) with check (true);

commit;
