-- List versions in the planner bootstrap.
--
-- Run after 20261222000000_hardening.sql.
-- Safe to run more than once. No data is changed.
--
-- Adds "versions": the row count and latest change time of the recipe and
-- suggestion lists, so the app reloads a list only when it has changed. Every
-- suggestion comment and revision also updates its suggestion row.

begin;

create or replace function public.get_meal_planner_bootstrap(requested_start_date date,requested_days integer default 4)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare current_user_id uuid:=(select auth.uid()); membership_record public.household_members%rowtype; household_json jsonb; members_json jsonb; meals_json jsonb; planner_json jsonb; needs_attention boolean; versions_json jsonb;
begin
 if current_user_id is null then raise exception 'Authentication required'; end if;
 if requested_start_date is null then raise exception 'Requested start date is required'; end if;
 if requested_days is null or requested_days<1 or requested_days>31 then raise exception 'Requested days must be between 1 and 31'; end if;
 select hm.* into membership_record from public.household_members hm where hm.user_id=current_user_id order by hm.joined_at limit 1;
 if membership_record.user_id is null then raise exception 'Household membership required'; end if;
 select jsonb_build_object('id',h.id,'name',h.name,'gap',h.gap,'baby_meal_enabled',h.baby_meal_enabled,'baby_meal_gap',h.baby_meal_gap,'created_at',h.created_at) into household_json from public.households h where h.id=membership_record.household_id;
 select coalesce(jsonb_agg(jsonb_build_object('household_id',hm.household_id,'user_id',hm.user_id,'role',hm.role,'display_name',hm.display_name,'joined_at',hm.joined_at) order by hm.joined_at),'[]'::jsonb) into members_json from public.household_members hm where hm.household_id=membership_record.household_id;
 select coalesce(jsonb_agg(to_jsonb(r) order by lower(r.name),r.name),'[]'::jsonb) into meals_json from (select m.id,m.household_id,m.category,m.name,m.is_active,m.recycled_at,m.created_at,m.updated_at from public.meals m where m.household_id=membership_record.household_id) r;
 planner_json:=public.get_meal_planner_range(membership_record.household_id,requested_start_date,requested_days);
 if membership_record.role='admin' then select exists(select 1 from public.meal_suggestions ms where ms.household_id=membership_record.household_id and ms.status='submitted') or exists(select 1 from public.recipe_suggestions rs where rs.household_id=membership_record.household_id and rs.status='submitted') into needs_attention;
 else select exists(select 1 from public.meal_suggestions ms where ms.household_id=membership_record.household_id and ms.suggested_by=current_user_id and ms.status='returned') or exists(select 1 from public.recipe_suggestions rs where rs.household_id=membership_record.household_id and rs.suggested_by=current_user_id and rs.status='returned') into needs_attention; end if;
 select jsonb_build_object(
   'recipes',(select jsonb_build_object('count',count(*),'updated_at',max(r.updated_at)) from public.recipes r where r.household_id=membership_record.household_id),
   'meal_suggestions',(select jsonb_build_object('count',count(*),'updated_at',max(ms.updated_at)) from public.meal_suggestions ms where ms.household_id=membership_record.household_id),
   'recipe_suggestions',(select jsonb_build_object('count',count(*),'updated_at',max(rs.updated_at)) from public.recipe_suggestions rs where rs.household_id=membership_record.household_id)
 ) into versions_json;
 return jsonb_build_object('household',household_json,'membership',jsonb_build_object('household_id',membership_record.household_id,'user_id',membership_record.user_id,'role',membership_record.role,'display_name',membership_record.display_name,'joined_at',membership_record.joined_at),'members',members_json,'meals',meals_json,'selections',planner_json->'selections','available_meals',planner_json->'available_meals','suggestions_need_attention',needs_attention,'window',planner_json->'window','versions',versions_json,'generated_at',now());
end;$$;

commit;
