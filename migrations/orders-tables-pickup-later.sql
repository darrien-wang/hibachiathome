-- 桌椅留到最后回来收（老板 2026-12-09）：桌椅先留在客人家，师傅当天最后一台做完再回来收。
-- 排班（/api/admin/day-map、份额页拖单）当这一场没桌椅，不给它和下一台之间多留 30 分。
alter table public.orders add column if not exists tables_pickup_later boolean not null default false;
