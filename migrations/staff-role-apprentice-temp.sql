-- 员工分类加「学徒」「临时工」（老板 2026-12-07：Emliy、易非是学徒，Albert、Sam 是临时工）。
-- 只是名单上的标签：派单、结算照厨师走（代码里只有 logistics 走另一套）。
alter table public.staff_members drop constraint if exists staff_members_role_check;
alter table public.staff_members add constraint staff_members_role_check
  check (role = any (array['chef'::text, 'apprentice'::text, 'temp'::text, 'logistics'::text]));
