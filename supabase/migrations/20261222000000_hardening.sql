-- Permission and validation hardening.
--
-- Fresh install: run after 20261210000000_baseline.sql.
-- Existing database: run after supabase/upgrades/2026-12-10.sql.
-- Safe to run more than once. No data is changed.

begin;

-- 1. No app function is callable without signing in. The baseline revoked
-- execute from PUBLIC only, but Supabase default privileges can also grant it
-- to anon directly. Extension functions are left alone.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as signature, p.prorettype = 'pg_catalog.trigger'::regtype as is_trigger
    from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prokind = 'f'
      and not exists (
        select 1 from pg_catalog.pg_depend d
        where d.classid = 'pg_catalog.pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
      )
  loop
    execute format('revoke all on function %s from public, anon', f.signature);
    if f.is_trigger then
      execute format('revoke all on function %s from authenticated', f.signature);
    end if;
  end loop;
end;
$$;

-- 2. The repeat rule is readable only by members of that household.
create or replace function public.effective_meal_gap(requested_household_id uuid,requested_category public.meal_category)
returns integer language sql stable security definer set search_path='' as $$
 select case when requested_category='baby_meal'::public.meal_category then h.baby_meal_gap else h.gap end
 from public.households h where h.id=requested_household_id and public.is_household_member(requested_household_id) and (requested_category<>'baby_meal'::public.meal_category or h.baby_meal_enabled);
$$;

-- 3. Recipe inserts are limited to the columns the app sets, as for meals.
revoke insert on public.recipes from authenticated;
grant insert (household_id, name, ingredients, method, notes, created_by)
  on public.recipes to authenticated;

-- 4. Clear length errors, matching the other suggestion functions.
create or replace function public.create_recipe_suggestion(requested_household_id uuid,suggested_name text,suggested_ingredients text,suggested_method text,suggested_notes text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare new_id uuid; n text:=trim(suggested_name); i text:=trim(suggested_ingredients); m text:=trim(suggested_method); x text:=nullif(trim(suggested_notes),'');
begin
 if not public.is_household_member(requested_household_id) then raise exception 'Household membership required'; end if;
 if n='' or length(n)>64 then raise exception 'Recipe name must be 1-64 characters'; end if;
 if i='' or length(i)>4000 then raise exception 'Ingredients must be 1-4000 characters'; end if;
 if m='' or length(m)>8000 then raise exception 'Method must be 1-8000 characters'; end if;
 if x is not null and length(x)>2000 then raise exception 'Notes must not exceed 2000 characters'; end if;
 insert into public.recipe_suggestions(household_id,suggested_by,name,ingredients,method,notes)
 values(requested_household_id,(select auth.uid()),n,i,m,x) returning id into new_id;
 insert into public.recipe_suggestion_revisions(household_id,suggestion_id,revision,name,ingredients,method,notes,changed_by,change_kind)
 values(requested_household_id,new_id,1,n,i,m,x,(select auth.uid()),'member_submit');
 return new_id;
end;$$;

create or replace function public.reject_recipe_suggestion(requested_suggestion_id uuid,rejection_comment text)
returns void language plpgsql security definer set search_path='' as $$
declare r public.recipe_suggestions%rowtype; c text:=trim(rejection_comment);
begin
 if c is null or c='' or length(c)>128 then raise exception 'Rejection reason must be 1-128 characters'; end if;
 select * into r from public.recipe_suggestions where id=requested_suggestion_id for update;
 if r.id is null or not public.is_household_admin(r.household_id) or r.status<>'submitted' then raise exception 'Recipe suggestion cannot be rejected'; end if;
 update public.recipe_suggestions set status='rejected',reviewed_by=(select auth.uid()),reviewed_at=now() where id=r.id;
 insert into public.recipe_suggestion_comments(household_id,suggestion_id,author_id,body) values(r.household_id,r.id,(select auth.uid()),c);
end;$$;

-- 5. Unused.
drop function if exists public.assert_meal_category_enabled(uuid, public.meal_category);

commit;
