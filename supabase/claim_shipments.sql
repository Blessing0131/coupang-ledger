-- 기존 장부에서 수집기 교체 전에 한 번 실행. 이전 반품의 배송 정보는 재조회 전까지 NULL.
alter table public.claims add column if not exists shipment_quantities text;
