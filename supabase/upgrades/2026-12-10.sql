-- Upgrade for an existing database.
-- Do NOT run this file on a fresh install; use the consolidated baseline instead.
-- Apply in one transaction in the Supabase SQL editor, then deploy the frontend.

begin;

-- 1. Recipe suggestion mutations require current membership and validate input.
create or replace function public.resubmit_recipe_suggestion(requested_suggestion_id uuid,revised_name text,revised_ingredients text,revised_method text,revised_notes text default null,member_reply text default null)
returns void language plpgsql security definer set search_path='' as $$
declare r public.recipe_suggestions%rowtype; n text:=trim(revised_name); i text:=trim(revised_ingredients); m text:=trim(revised_method); x text:=nullif(trim(revised_notes),''); c text:=nullif(trim(member_reply),''); nr integer;
begin
 if n='' or length(n)>64 then raise exception 'Recipe name must be 1-64 characters'; end if;
 if i='' or length(i)>4000 then raise exception 'Ingredients must be 1-4000 characters'; end if;
 if m='' or length(m)>8000 then raise exception 'Method must be 1-8000 characters'; end if;
 if x is not null and length(x)>2000 then raise exception 'Notes must not exceed 2000 characters'; end if;
 if c is not null and length(c)>128 then raise exception 'Reply must not exceed 128 characters'; end if;
 select * into r from public.recipe_suggestions where id=requested_suggestion_id for update;
 if r.id is null then raise exception 'Suggestion not found'; end if;
 if not public.is_household_member(r.household_id) then raise exception 'Current household membership required'; end if;
 if r.suggested_by<>(select auth.uid()) or r.status<>'returned' then raise exception 'Recipe suggestion cannot be resubmitted'; end if;
 nr:=r.revision+1;
 insert into public.recipe_suggestion_revisions(household_id,suggestion_id,revision,name,ingredients,method,notes,changed_by,change_kind) values(r.household_id,r.id,nr,n,i,m,x,(select auth.uid()),'member_resubmit');
 if c is not null then insert into public.recipe_suggestion_comments(household_id,suggestion_id,author_id,body) values(r.household_id,r.id,(select auth.uid()),c); end if;
 update public.recipe_suggestions set name=n,ingredients=i,method=m,notes=x,status='submitted',revision=nr,submitted_at=now(),reviewed_by=null,reviewed_at=null where id=r.id;
end;$$;

create or replace function public.withdraw_recipe_suggestion(requested_suggestion_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare r public.recipe_suggestions%rowtype;
begin
 select * into r from public.recipe_suggestions where id=requested_suggestion_id for update;
 if r.id is null then raise exception 'Suggestion not found'; end if;
 if not public.is_household_member(r.household_id) then raise exception 'Current household membership required'; end if;
 if r.suggested_by<>(select auth.uid()) or r.status not in('submitted','returned') then raise exception 'Recipe suggestion cannot be withdrawn'; end if;
 update public.recipe_suggestions set status='withdrawn' where id=r.id;
end;$$;

-- 2. Recipe approval records admin edits in the revision history.
create or replace function public.approve_recipe_suggestion(requested_suggestion_id uuid,approved_name text,approved_ingredients text,approved_method text,approved_notes text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare r public.recipe_suggestions%rowtype; new_id uuid; n text:=trim(approved_name); i text:=trim(approved_ingredients); m text:=trim(approved_method); x text:=nullif(trim(approved_notes),''); final_revision integer; admin_changed boolean;
begin
 if n='' or length(n)>64 then raise exception 'Recipe name must be 1-64 characters'; end if;
 if i='' or length(i)>4000 then raise exception 'Ingredients must be 1-4000 characters'; end if;
 if m='' or length(m)>8000 then raise exception 'Method must be 1-8000 characters'; end if;
 if x is not null and length(x)>2000 then raise exception 'Notes must not exceed 2000 characters'; end if;
 select * into r from public.recipe_suggestions where id=requested_suggestion_id for update;
 if r.id is null then raise exception 'Suggestion not found'; end if;
 if not public.is_household_admin(r.household_id) or r.status<>'submitted' then raise exception 'Recipe suggestion cannot be approved'; end if;
 admin_changed := n is distinct from r.name or i is distinct from r.ingredients or m is distinct from r.method or x is distinct from r.notes;
 final_revision := r.revision;
 if admin_changed then
   final_revision := final_revision + 1;
   insert into public.recipe_suggestion_revisions(household_id,suggestion_id,revision,name,ingredients,method,notes,changed_by,change_kind)
   values(r.household_id,r.id,final_revision,n,i,m,x,(select auth.uid()),'admin_edit_approve');
 end if;
 insert into public.recipes(household_id,name,ingredients,method,notes,created_by) values(r.household_id,n,i,m,x,(select auth.uid())) returning id into new_id;
 update public.recipe_suggestions set name=n,ingredients=i,method=m,notes=x,status='approved',revision=final_revision,approved_recipe_id=new_id,reviewed_by=(select auth.uid()),reviewed_at=now() where id=r.id;
 return new_id;
end;$$;

-- 3. Timezone-safe Clear Plans: replace the one-argument function.
drop function if exists public.clear_future_plans(uuid);
create or replace function public.clear_future_plans(
  requested_household_id uuid,
  requested_today date default null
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
    and ms.service_date > coalesce(requested_today, current_date);
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;
revoke all on function public.clear_future_plans(uuid, date) from public;
grant execute on function public.clear_future_plans(uuid, date) to authenticated;

-- 4. Match the baseline by revoking direct recipe identity sequence access.
revoke all on sequence public.recipe_suggestion_revisions_id_seq from anon, authenticated;
revoke all on sequence public.recipe_suggestion_comments_id_seq from anon, authenticated;

commit;
