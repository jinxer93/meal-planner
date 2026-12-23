-- Save a planner choice and return the updated plan in one request.
--
-- Run after 20261223000000_list_versions.sql.
-- Safe to run more than once. No data is changed. Adds one function and leaves
-- the existing ones as they are, so older versions of the app keep working.
-- To undo: drop function public.save_meal_selection(uuid,date,public.meal_category,uuid,date,integer);
--
-- A null meal clears the slot. Only the saved category is returned, because the
-- repeat rule never affects another one.

begin;

create or replace function public.save_meal_selection(
  requested_household_id uuid,
  requested_service_date date,
  requested_category public.meal_category,
  requested_meal_id uuid,
  requested_start_date date,
  requested_days integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cleared_dates jsonb := '[]'::jsonb;
  selections_json jsonb;
  availability_json jsonb;
begin
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;

  -- Held until commit, so saved_at has the same order as the saves themselves.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('meal-plan:' || requested_household_id::text, 0)
  );

  if requested_meal_id is null then
    perform public.clear_meal_selection(
      requested_household_id, requested_service_date, requested_category
    );
  else
    cleared_dates := public.set_meal_selection(
      requested_household_id, requested_service_date, requested_category, requested_meal_id
    ) -> 'cleared_dates';
  end if;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.service_date), '[]'::jsonb)
    into selections_json
  from (
    select ms.household_id, ms.service_date, ms.category, ms.meal_id, ms.updated_at, ms.updated_by
    from public.meal_selections ms
    where ms.household_id = requested_household_id
      and ms.category = requested_category
      and ms.service_date between requested_start_date and requested_start_date + requested_days - 1
  ) r;

  select coalesce(
      jsonb_agg(to_jsonb(r) order by r.service_date, lower(r.meal_name), r.meal_name),
      '[]'::jsonb
    )
    into availability_json
  from public.available_meals_for_range(
    requested_household_id, requested_start_date, requested_days
  ) r
  where r.category = requested_category;

  return jsonb_build_object(
    'cleared_dates', cleared_dates,
    'selections', selections_json,
    'available_meals', availability_json,
    'saved_at', extract(epoch from clock_timestamp())
  );
end;
$$;

revoke all on function public.save_meal_selection(uuid, date, public.meal_category, uuid, date, integer)
  from public, anon;
grant execute on function public.save_meal_selection(uuid, date, public.meal_category, uuid, date, integer)
  to authenticated;

commit;
