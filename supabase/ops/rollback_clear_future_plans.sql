-- One-off rollback for Clear Future Plans.
--
-- The deepseek upgrade replaces clear_future_plans(uuid) with
-- clear_future_plans(uuid, date), while the live test frontend calls the
-- one-argument form.
--
-- Use this only when reverting the frontend to the test branch:
--   1. redeploy the test frontend (or accept a brief gap for Clear Plans);
--   2. run this file in the Supabase SQL Editor;
--   3. verify Clear Future Plans in Settings.
--
-- If the deepseek upgrade was never applied, this file is harmless: it simply
-- recreates the one-argument function.
--
-- To redeploy deepseek later, re-run section 3 of
-- supabase/upgrades/2026-12-10.sql and then deploy the frontend.

begin;

drop function if exists public.clear_future_plans(uuid, date);

create or replace function public.clear_future_plans(
  requested_household_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_count integer := 0;
begin
  if not public.is_household_admin(requested_household_id) then
    raise exception 'Household admin access required';
  end if;

  delete from public.meal_selections ms
  where ms.household_id = requested_household_id
    and ms.service_date > current_date;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.clear_future_plans(uuid) from public;
grant execute on function public.clear_future_plans(uuid) to authenticated;

commit;
