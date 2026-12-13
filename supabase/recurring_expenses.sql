-- 매달 나가는 돈(보험료·대출이자 같은 고정지출)을 한 번 등록해 두면 월 손익에 달마다 자동으로 넣는다.
-- schema.sql 다음(README의 SQL 실행 순서 맨 끝)에 Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 안전하다.
--
-- 계산 규칙(web/lib/profit.ts):
-- - start_month 부터 end_month 까지(비어 있으면 계속) 그 달 월 손익에 amount 를 넣는다.
-- - 그 달에 '이 달만 다른 금액'으로 넣은 비용(expenses.recurring_id = 이 항목)이 있으면 직접 넣은 금액을 쓴다.
--   연결이 없는 예전 비용은 같은 항목(category)·같은 이름(memo = name)이면 항목 하나만 대신한다.
-- - 같은 항목·같은 이름의 항목은 기간이 겹치게 두 개 둘 수 없다(화면에서 막고, 끝 달이 없는 항목은 아래 색인으로도 막음).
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

-- '이 달만 다른 금액'으로 넣은 비용이 어느 매달 항목을 대신하는지(항목 이름을 바꿔도 연결 유지). 항목을 지우면 연결만 풀린다.
alter table public.expenses add column if not exists recurring_id bigint;
-- '이 달만 다른 금액'을 다시 넣으면 그 달 비용의 금액만 고친다(schema.sql 은 추가·삭제만 허용).
grant update on public.expenses to authenticated;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_recurring_id_fkey') then
    alter table public.expenses add constraint expenses_recurring_id_fkey
      foreign key (recurring_id) references public.recurring_expenses(id) on delete set null;
  end if;
end $$;

-- 끝 달이 없는(계속 나가는) 같은 항목·같은 이름은 하나만. 이미 겹치는 줄이 있으면 색인을 만들지 않고 안내만 한다
-- (화면에서 하나를 끝내거나 지운 뒤 이 파일을 다시 실행하면 만들어진다).
do $$
begin
  if exists (
    select 1 from public.recurring_expenses where end_month is null
    group by category, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) having count(*) > 1
  ) then
    raise notice '같은 항목·같은 이름으로 계속 나가는 항목이 두 개 이상 있어 중복 막기 색인을 만들지 않았어요. 비용 입력 화면에서 하나를 정리한 뒤 다시 실행해 주세요.';
  else
    create unique index if not exists recurring_expenses_open_name
      on public.recurring_expenses (category, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')))
      where end_month is null;
  end if;
end $$;

commit;
