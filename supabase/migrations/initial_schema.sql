-- Private Household Meal Planner
-- Consolidated baseline migration

begin;

create extension if not exists pgcrypto;

-- ============================================================
-- ENUMS
-- ============================================================

create type public.household_role as enum ('admin', 'member');
create type public.meal_category as enum ('breakfast', 'lunch_gravy', 'lunch_dry', 'dinner', 'baby_meal');
create type public.meal_suggestion_status as enum (
  'submitted',
  'returned',
  'rejected',
  'approved',
  'withdrawn'
);
create type public.meal_suggestion_change_kind as enum (
  'member_submit',
  'member_resubmit',
  'admin_edit_approve'
);
create type public.recipe_suggestion_status as enum ('submitted','returned','rejected','approved','withdrawn');
create type public.recipe_suggestion_change_kind as enum ('member_submit','member_resubmit','admin_edit_approve');

-- ============================================================
-- TABLES
-- ============================================================

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null
    constraint households_name_check
    check (length(trim(name)) between 1 and 64),
  max_members smallint not null default 2
    constraint households_max_members_check
    check (max_members between 1 and 50),
  gap smallint not null default 6
    constraint households_gap_check
    check (gap between 0 and 13),
  baby_meal_enabled boolean not null default false,
  baby_meal_gap smallint not null default 0
    constraint households_baby_meal_gap_check
    check (baby_meal_gap between 0 and 13),
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null
    references public.households(id) on delete cascade,
  user_id uuid not null
    references auth.users(id) on delete cascade,
  role public.household_role not null default 'member',
  display_name text not null
    constraint household_members_display_name_check
    check (length(trim(display_name)) between 1 and 64),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create index household_members_user_idx
  on public.household_members(user_id);

create table public.meals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null
    references public.households(id) on delete cascade,
  category public.meal_category not null,
  name text not null
    constraint meals_name_check
    check (length(trim(name)) between 1 and 64),
  is_active boolean not null default true,
  recycled_at timestamptz,
  recycled_by uuid references auth.users(id),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint meals_household_category_id_unique
    unique (household_id, category, id),

  constraint meals_recycle_state_check
    check (
      (is_active and recycled_at is null and recycled_by is null)
      or
      (not is_active and recycled_at is not null and recycled_by is not null)
    )
);

create unique index meals_household_category_name_ci_unique
  on public.meals (household_id, category, lower(trim(name)));

create index meals_household_category_active_idx
  on public.meals(household_id, category, is_active);

create table public.meal_selections (
  household_id uuid not null
    references public.households(id) on delete cascade,
  service_date date not null,
  category public.meal_category not null,
  meal_id uuid not null,
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),

  primary key (household_id, service_date, category),

  constraint meal_selections_matching_meal_fk
    foreign key (household_id, category, meal_id)
    references public.meals(household_id, category, id)
    on delete restrict
);

create index meal_selections_history_idx
  on public.meal_selections(household_id, category, service_date);

create index meal_selections_meal_idx
  on public.meal_selections(meal_id);

create table public.meal_suggestions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null
    references public.households(id) on delete cascade,
  suggested_by uuid not null
    references auth.users(id) on delete cascade,
  category public.meal_category not null,
  name text not null
    constraint meal_suggestions_name_check
    check (length(trim(name)) between 1 and 64),
  status public.meal_suggestion_status not null default 'submitted',
  revision integer not null default 1
    constraint meal_suggestions_revision_check
    check (revision > 0),
  submitted_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  approved_meal_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint meal_suggestions_household_id_unique
    unique (household_id, id),

  constraint meal_suggestions_approved_meal_fk
    foreign key (household_id, category, approved_meal_id)
    references public.meals(household_id, category, id)
    on delete restrict,

  constraint meal_suggestions_review_state_check
    check (
      (
        status in ('returned', 'rejected', 'approved')
        and reviewed_by is not null
        and reviewed_at is not null
      )
      or status in ('submitted', 'withdrawn')
    ),

  constraint meal_suggestions_approval_state_check
    check (
      (status = 'approved' and approved_meal_id is not null)
      or
      (status <> 'approved' and approved_meal_id is null)
    )
);

create index meal_suggestions_household_status_idx
  on public.meal_suggestions(household_id, status);

create index meal_suggestions_submitter_idx
  on public.meal_suggestions(suggested_by);

create table public.meal_suggestion_revisions (
  id bigint generated always as identity primary key,
  household_id uuid not null,
  suggestion_id uuid not null,
  revision integer not null check (revision > 0),
  category public.meal_category not null,
  name text not null
    constraint meal_suggestion_revisions_name_check
    check (length(trim(name)) between 1 and 64),
  changed_by uuid not null references auth.users(id),
  change_kind public.meal_suggestion_change_kind not null,
  created_at timestamptz not null default now(),

  constraint meal_suggestion_revisions_suggestion_fk
    foreign key (household_id, suggestion_id)
    references public.meal_suggestions(household_id, id)
    on delete cascade,

  constraint meal_suggestion_revision_unique
    unique (suggestion_id, revision)
);

create index meal_suggestion_revisions_thread_idx
  on public.meal_suggestion_revisions(household_id, suggestion_id, revision);

create table public.meal_suggestion_comments (
  id bigint generated always as identity primary key,
  household_id uuid not null,
  suggestion_id uuid not null,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null
    constraint meal_suggestion_comments_body_check
    check (length(trim(body)) between 1 and 128),
  created_at timestamptz not null default now(),

  constraint meal_suggestion_comments_suggestion_fk
    foreign key (household_id, suggestion_id)
    references public.meal_suggestions(household_id, id)
    on delete cascade
);

create index meal_suggestion_comments_thread_idx
  on public.meal_suggestion_comments(household_id, suggestion_id, created_at);


create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 64),
  ingredients text not null check (length(trim(ingredients)) between 1 and 4000),
  method text not null check (length(trim(method)) between 1 and 8000),
  notes text check (notes is null or length(trim(notes)) between 1 and 2000),
  is_active boolean not null default true,
  recycled_at timestamptz,
  recycled_by uuid references auth.users(id),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id),
  constraint recipes_recycle_state_check
    check (
      (is_active and recycled_at is null and recycled_by is null)
      or
      (not is_active and recycled_at is not null and recycled_by is not null)
    )
);
create unique index recipes_household_name_ci_unique on public.recipes(household_id, lower(trim(name)));
create index recipes_household_active_idx on public.recipes(household_id, is_active);

create table public.recipe_suggestions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  suggested_by uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 64),
  ingredients text not null check (length(trim(ingredients)) between 1 and 4000),
  method text not null check (length(trim(method)) between 1 and 8000),
  notes text check (notes is null or length(trim(notes)) between 1 and 2000),
  status public.recipe_suggestion_status not null default 'submitted',
  revision integer not null default 1 check (revision > 0),
  submitted_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  approved_recipe_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id),
  foreign key (household_id, approved_recipe_id) references public.recipes(household_id,id) on delete restrict,
  check ((status in ('returned','rejected','approved') and reviewed_by is not null and reviewed_at is not null) or status in ('submitted','withdrawn')),
  check ((status='approved' and approved_recipe_id is not null) or (status<>'approved' and approved_recipe_id is null))
);
create index recipe_suggestions_household_status_idx on public.recipe_suggestions(household_id,status);
create index recipe_suggestions_submitter_idx on public.recipe_suggestions(suggested_by);

create table public.recipe_suggestion_revisions (
  id bigint generated always as identity primary key,
  household_id uuid not null,
  suggestion_id uuid not null,
  revision integer not null check (revision>0),
  name text not null,
  ingredients text not null,
  method text not null,
  notes text,
  changed_by uuid not null references auth.users(id),
  change_kind public.recipe_suggestion_change_kind not null,
  created_at timestamptz not null default now(),
  foreign key (household_id,suggestion_id) references public.recipe_suggestions(household_id,id) on delete cascade,
  unique(suggestion_id,revision)
);
create index recipe_suggestion_revisions_thread_idx on public.recipe_suggestion_revisions(household_id,suggestion_id,revision);

create table public.recipe_suggestion_comments (
  id bigint generated always as identity primary key,
  household_id uuid not null,
  suggestion_id uuid not null,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (length(trim(body)) between 1 and 128),
  created_at timestamptz not null default now(),
  foreign key (household_id,suggestion_id) references public.recipe_suggestions(household_id,id) on delete cascade
);
create index recipe_suggestion_comments_thread_idx on public.recipe_suggestion_comments(household_id,suggestion_id,created_at);

-- ============================================================
-- ACCESS HELPERS
-- ============================================================

create or replace function public.is_household_member(
  requested_household_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.household_members hm
    where hm.household_id = requested_household_id
      and hm.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_household_admin(
  requested_household_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.household_members hm
    where hm.household_id = requested_household_id
      and hm.user_id = (select auth.uid())
      and hm.role = 'admin'
  );
$$;

revoke all on function public.is_household_member(uuid) from public;
revoke all on function public.is_household_admin(uuid) from public;
grant execute on function public.is_household_member(uuid) to authenticated;
grant execute on function public.is_household_admin(uuid) to authenticated;

-- ============================================================
-- TRIGGERS
-- ============================================================

create or replace function public.enforce_household_capacity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  allowed_members integer;
  current_members integer;
begin
  select h.max_members
    into allowed_members
  from public.households h
  where h.id = new.household_id
  for update;

  if allowed_members is null then
    raise exception 'Household does not exist';
  end if;

  select count(*)
    into current_members
  from public.household_members hm
  where hm.household_id = new.household_id;

  if current_members >= allowed_members then
    raise exception 'Household member limit reached';
  end if;

  return new;
end;
$$;

create trigger check_household_capacity
before insert on public.household_members
for each row execute function public.enforce_household_capacity();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger meals_set_updated_at
before update on public.meals
for each row execute function public.set_updated_at();

create trigger meal_suggestions_set_updated_at
before update on public.meal_suggestions
for each row execute function public.set_updated_at();
create trigger recipes_set_updated_at before update on public.recipes for each row execute function public.set_updated_at();
create trigger recipe_suggestions_set_updated_at before update on public.recipe_suggestions for each row execute function public.set_updated_at();

revoke all on function public.enforce_household_capacity() from public;
revoke all on function public.set_updated_at() from public;

-- ============================================================
-- PLANNER RPCS
-- ============================================================

-- Advisory availability filter: the same category's meals selected during
-- the household-configured preceding gap are omitted. This rule is not enforced on writes.
create or replace function public.available_meals(
  requested_household_id uuid,
  requested_category public.meal_category,
  requested_date date
)
returns table (
  id uuid,
  name text,
  category public.meal_category,
  currently_selected boolean
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  household_gap integer;
begin
  if requested_date is null then
    raise exception 'Requested date is required';
  end if;
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;

  select h.gap
  into household_gap
  from public.households h
  where h.id = requested_household_id;

  if household_gap is null then
    raise exception 'Household not found';
  end if;

  return query
  select
    m.id,
    m.name,
    m.category,
    exists (
      select 1
      from public.meal_selections current_selection
      where current_selection.household_id = requested_household_id
        and current_selection.service_date = requested_date
        and current_selection.category = requested_category
        and current_selection.meal_id = m.id
    )
  from public.meals m
  where m.household_id = requested_household_id
    and m.category = requested_category
    and m.is_active = true
    and (
      household_gap = 0
      or not exists (
        select 1
        from public.meal_selections previous_selection
        where previous_selection.household_id = requested_household_id
          and previous_selection.category = requested_category
          and previous_selection.meal_id = m.id
          and previous_selection.service_date
              between requested_date - household_gap and requested_date - 1
      )
      or exists (
        select 1
        from public.meal_selections current_selection
        where current_selection.household_id = requested_household_id
          and current_selection.service_date = requested_date
          and current_selection.category = requested_category
          and current_selection.meal_id = m.id
      )
    )
  order by lower(m.name), m.name;
end;
$$;
create or replace function public.set_meal_selection(
  requested_household_id uuid,
  requested_service_date date,
  requested_category public.meal_category,
  requested_meal_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  household_gap integer;
  cleared_dates jsonb := '[]'::jsonb;
begin
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;
  if requested_service_date is null then
    raise exception 'Service date is required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'meal-plan:' || requested_household_id::text,
      0
    )
  );

  select h.gap
  into household_gap
  from public.households h
  where h.id = requested_household_id;

  if household_gap is null then
    raise exception 'Household not found';
  end if;

  if not exists (
    select 1
    from public.meals m
    where m.id = requested_meal_id
      and m.household_id = requested_household_id
      and m.category = requested_category
      and m.is_active = true
  ) then
    raise exception 'Meal is unavailable or belongs to another household/category';
  end if;

  if household_gap > 0 and exists (
    select 1
    from public.meal_selections previous_selection
    where previous_selection.household_id = requested_household_id
      and previous_selection.category = requested_category
      and previous_selection.meal_id = requested_meal_id
      and previous_selection.service_date
        between requested_service_date - household_gap
            and requested_service_date - 1
  ) then
    raise exception
      'This meal was planned within the previous % days',
      household_gap;
  end if;

  if household_gap > 0 then
    with deleted_future as (
      delete from public.meal_selections future_selection
      where future_selection.household_id = requested_household_id
        and future_selection.category = requested_category
        and future_selection.meal_id = requested_meal_id
        and future_selection.service_date
          between requested_service_date + 1
              and requested_service_date + household_gap
      returning future_selection.service_date
    )
    select coalesce(
      jsonb_agg(deleted_future.service_date order by deleted_future.service_date),
      '[]'::jsonb
    )
    into cleared_dates
    from deleted_future;
  end if;

  insert into public.meal_selections (
    household_id, service_date, category, meal_id, updated_by, updated_at
  )
  values (
    requested_household_id, requested_service_date, requested_category,
    requested_meal_id, (select auth.uid()), now()
  )
  on conflict (household_id, service_date, category)
  do update set
    meal_id = excluded.meal_id,
    updated_by = (select auth.uid()),
    updated_at = now();

  return jsonb_build_object(
    'saved_date', requested_service_date,
    'cleared_dates', cleared_dates
  );
end;
$$;
create or replace function public.clear_meal_selection(
  requested_household_id uuid,
  requested_service_date date,
  requested_category public.meal_category
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;

  delete from public.meal_selections ms
  where ms.household_id = requested_household_id
    and ms.service_date = requested_service_date
    and ms.category = requested_category;
end;
$$;

create or replace function public.available_meals_for_range(
  requested_household_id uuid,
  requested_start_date date,
  requested_days integer default 7
)
returns table (
  service_date date,
  category public.meal_category,
  meal_id uuid,
  meal_name text,
  currently_selected boolean
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  household_gap integer;
begin
  if requested_start_date is null then
    raise exception 'Requested start date is required';
  end if;
  if requested_days is null or requested_days < 1 or requested_days > 31 then
    raise exception 'Requested days must be between 1 and 31';
  end if;
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;

  select h.gap
  into household_gap
  from public.households h
  where h.id = requested_household_id;

  if household_gap is null then
    raise exception 'Household not found';
  end if;

  return query
  with requested_dates as (
    select generated_date::date as service_date
    from generate_series(
      requested_start_date::timestamp,
      (requested_start_date + requested_days - 1)::timestamp,
      interval '1 day'
    ) as generated_date
  ),
  requested_slots as (
    select
      requested_dates.service_date,
      category_value.category
    from requested_dates
    cross join unnest(enum_range(null::public.meal_category))
      as category_value(category)
  )
  select
    requested_slots.service_date,
    requested_slots.category,
    m.id as meal_id,
    m.name as meal_name,
    exists (
      select 1
      from public.meal_selections current_selection
      where current_selection.household_id = requested_household_id
        and current_selection.service_date = requested_slots.service_date
        and current_selection.category = requested_slots.category
        and current_selection.meal_id = m.id
    ) as currently_selected
  from requested_slots
  join public.meals m
    on m.household_id = requested_household_id
   and m.category = requested_slots.category
   and m.is_active = true
  where
    household_gap = 0
    or not exists (
      select 1
      from public.meal_selections previous_selection
      where previous_selection.household_id = requested_household_id
        and previous_selection.category = requested_slots.category
        and previous_selection.meal_id = m.id
        and previous_selection.service_date
          between requested_slots.service_date - household_gap
              and requested_slots.service_date - 1
    )
    or exists (
      select 1
      from public.meal_selections current_selection
      where current_selection.household_id = requested_household_id
        and current_selection.service_date = requested_slots.service_date
        and current_selection.category = requested_slots.category
        and current_selection.meal_id = m.id
    )
  order by
    requested_slots.service_date,
    requested_slots.category,
    lower(m.name),
    m.name;
end;
$$;
create or replace function public.get_meal_planner_range(
  requested_household_id uuid,
  requested_start_date date,
  requested_days integer default 4
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  selections_json jsonb;
  availability_json jsonb;
begin
  if requested_start_date is null then raise exception 'Requested start date is required'; end if;
  if requested_days is null or requested_days < 1 or requested_days > 31 then
    raise exception 'Requested days must be between 1 and 31';
  end if;
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.service_date, r.category), '[]'::jsonb)
  into selections_json
  from (
    select ms.household_id, ms.service_date, ms.category, ms.meal_id, ms.updated_at, ms.updated_by
    from public.meal_selections ms
    where ms.household_id = requested_household_id
      and ms.service_date between requested_start_date and requested_start_date + requested_days - 1
  ) r;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.service_date, r.category, lower(r.meal_name), r.meal_name), '[]'::jsonb)
  into availability_json
  from public.available_meals_for_range(requested_household_id, requested_start_date, requested_days) r;

  return jsonb_build_object(
    'selections', selections_json,
    'available_meals', availability_json,
    'window', jsonb_build_object('start_date', requested_start_date, 'days', requested_days)
  );
end;
$$;

create or replace function public.get_meal_planner_bootstrap(
  requested_start_date date,
  requested_days integer default 4
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  membership_record public.household_members%rowtype;
  household_json jsonb;
  members_json jsonb;
  meals_json jsonb;
  planner_json jsonb;
  needs_attention boolean;
begin
  if current_user_id is null then raise exception 'Authentication required'; end if;
  if requested_start_date is null then raise exception 'Requested start date is required'; end if;
  if requested_days is null or requested_days < 1 or requested_days > 31 then
    raise exception 'Requested days must be between 1 and 31';
  end if;

  select hm.* into membership_record
  from public.household_members hm
  where hm.user_id = current_user_id
  order by hm.joined_at limit 1;
  if membership_record.user_id is null then raise exception 'Household membership required'; end if;

  select jsonb_build_object('id', h.id, 'name', h.name, 'gap', h.gap, 'created_at', h.created_at)
  into household_json from public.households h where h.id = membership_record.household_id;
  if household_json is null then raise exception 'Household not found'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'household_id', hm.household_id, 'user_id', hm.user_id, 'role', hm.role,
    'display_name', hm.display_name, 'joined_at', hm.joined_at
  ) order by hm.joined_at), '[]'::jsonb)
  into members_json from public.household_members hm
  where hm.household_id = membership_record.household_id;

  select coalesce(jsonb_agg(to_jsonb(r) order by lower(r.name), r.name), '[]'::jsonb)
  into meals_json
  from (
    select m.id, m.household_id, m.category, m.name, m.is_active, m.recycled_at, m.created_at, m.updated_at
    from public.meals m where m.household_id = membership_record.household_id
  ) r;

  planner_json := public.get_meal_planner_range(
    membership_record.household_id, requested_start_date, requested_days
  );

  if membership_record.role = 'admin' then
    select exists(select 1 from public.meal_suggestions ms where ms.household_id=membership_record.household_id and ms.status='submitted')
      or exists(select 1 from public.recipe_suggestions rs where rs.household_id=membership_record.household_id and rs.status='submitted')
    into needs_attention;
  else
    select exists(select 1 from public.meal_suggestions ms where ms.household_id=membership_record.household_id and ms.suggested_by=current_user_id and ms.status='returned')
      or exists(select 1 from public.recipe_suggestions rs where rs.household_id=membership_record.household_id and rs.suggested_by=current_user_id and rs.status='returned')
    into needs_attention;
  end if;

  return jsonb_build_object(
    'household', household_json,
    'membership', jsonb_build_object(
      'household_id', membership_record.household_id, 'user_id', membership_record.user_id,
      'role', membership_record.role, 'display_name', membership_record.display_name,
      'joined_at', membership_record.joined_at
    ),
    'members', members_json,
    'meals', meals_json,
    'selections', planner_json -> 'selections',
    'available_meals', planner_json -> 'available_meals',
    'suggestions_need_attention', needs_attention,
    'window', planner_json -> 'window',
    'generated_at', now()
  );
end;
$$;

-- ============================================================
-- SUGGESTION RPCS - DIRECT SUBMISSION
-- ============================================================

create or replace function public.create_meal_suggestion(
  requested_household_id uuid,
  suggested_name text,
  suggested_category public.meal_category
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_name text;
  new_suggestion_id uuid;
begin
  if not public.is_household_member(requested_household_id) then
    raise exception 'Household membership required';
  end if;

  clean_name := trim(suggested_name);
  if clean_name = '' or length(clean_name) > 64 then
    raise exception 'Meal name must be 1-64 characters';
  end if;

  insert into public.meal_suggestions (
    household_id, suggested_by, category, name,
    status, revision, submitted_at
  )
  values (
    requested_household_id, (select auth.uid()), suggested_category,
    clean_name, 'submitted', 1, now()
  )
  returning id into new_suggestion_id;

  insert into public.meal_suggestion_revisions (
    household_id, suggestion_id, revision, category, name,
    changed_by, change_kind
  )
  values (
    requested_household_id, new_suggestion_id, 1, suggested_category,
    clean_name, (select auth.uid()), 'member_submit'
  );

  return new_suggestion_id;
end;
$$;

create or replace function public.return_meal_suggestion(
  requested_suggestion_id uuid,
  review_comment text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  suggestion_record public.meal_suggestions%rowtype;
  clean_comment text;
begin
  clean_comment := trim(review_comment);
  if clean_comment = '' or length(clean_comment) > 128 then
    raise exception 'Return comment must be 1-128 characters';
  end if;

  select * into suggestion_record
  from public.meal_suggestions
  where id = requested_suggestion_id
  for update;

  if suggestion_record.id is null then
    raise exception 'Suggestion not found';
  end if;
  if not public.is_household_admin(suggestion_record.household_id) then
    raise exception 'Household admin access required';
  end if;
  if suggestion_record.status <> 'submitted' then
    raise exception 'Only submitted suggestions can be returned';
  end if;

  update public.meal_suggestions
  set status = 'returned',
      reviewed_by = (select auth.uid()),
      reviewed_at = now()
  where id = suggestion_record.id;

  insert into public.meal_suggestion_comments (
    household_id, suggestion_id, author_id, body
  )
  values (
    suggestion_record.household_id, suggestion_record.id,
    (select auth.uid()), clean_comment
  );
end;
$$;

create or replace function public.resubmit_meal_suggestion(
  requested_suggestion_id uuid,
  revised_name text,
  revised_category public.meal_category,
  member_reply text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  suggestion_record public.meal_suggestions%rowtype;
  clean_name text;
  clean_reply text;
  next_revision integer;
begin
  clean_name := trim(revised_name);
  clean_reply := nullif(trim(member_reply), '');

  if clean_name = '' or length(clean_name) > 64 then
    raise exception 'Meal name must be 1-64 characters';
  end if;
  if clean_reply is not null and length(clean_reply) > 128 then
    raise exception 'Reply must not exceed 128 characters';
  end if;

  select * into suggestion_record
  from public.meal_suggestions
  where id = requested_suggestion_id
  for update;

  if suggestion_record.id is null then
    raise exception 'Suggestion not found';
  end if;
  if not public.is_household_member(suggestion_record.household_id) then
    raise exception 'Current household membership required';
  end if;
  if suggestion_record.suggested_by <> (select auth.uid()) then
    raise exception 'Only the submitting member can resubmit';
  end if;
  if suggestion_record.status <> 'returned' then
    raise exception 'Only returned suggestions can be resubmitted';
  end if;

  next_revision := suggestion_record.revision + 1;

  insert into public.meal_suggestion_revisions (
    household_id, suggestion_id, revision, category, name,
    changed_by, change_kind
  )
  values (
    suggestion_record.household_id, suggestion_record.id, next_revision,
    revised_category, clean_name, (select auth.uid()), 'member_resubmit'
  );

  if clean_reply is not null then
    insert into public.meal_suggestion_comments (
      household_id, suggestion_id, author_id, body
    )
    values (
      suggestion_record.household_id, suggestion_record.id,
      (select auth.uid()), clean_reply
    );
  end if;

  update public.meal_suggestions
  set name = clean_name,
      category = revised_category,
      status = 'submitted',
      revision = next_revision,
      submitted_at = now(),
      reviewed_by = null,
      reviewed_at = null
  where id = suggestion_record.id;
end;
$$;

create or replace function public.approve_meal_suggestion(
  requested_suggestion_id uuid,
  approved_name text default null,
  approved_category public.meal_category default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  suggestion_record public.meal_suggestions%rowtype;
  final_name text;
  final_category public.meal_category;
  new_meal_id uuid;
  final_revision integer;
  admin_changed boolean;
begin
  select * into suggestion_record
  from public.meal_suggestions
  where id = requested_suggestion_id
  for update;

  if suggestion_record.id is null then
    raise exception 'Suggestion not found';
  end if;
  if not public.is_household_admin(suggestion_record.household_id) then
    raise exception 'Household admin access required';
  end if;
  if suggestion_record.status <> 'submitted' then
    raise exception 'Only submitted suggestions can be approved';
  end if;

  final_name := trim(coalesce(approved_name, suggestion_record.name));
  final_category := coalesce(approved_category, suggestion_record.category);

  if final_name = '' or length(final_name) > 64 then
    raise exception 'Meal name must be 1-64 characters';
  end if;

  admin_changed :=
    final_name is distinct from suggestion_record.name
    or final_category is distinct from suggestion_record.category;

  final_revision := suggestion_record.revision;
  if admin_changed then
    final_revision := final_revision + 1;
    insert into public.meal_suggestion_revisions (
      household_id, suggestion_id, revision, category, name,
      changed_by, change_kind
    )
    values (
      suggestion_record.household_id, suggestion_record.id, final_revision,
      final_category, final_name, (select auth.uid()), 'admin_edit_approve'
    );
  end if;

  insert into public.meals (
    household_id, category, name, is_active, created_by
  )
  values (
    suggestion_record.household_id, final_category, final_name,
    true, (select auth.uid())
  )
  returning id into new_meal_id;

  update public.meal_suggestions
  set name = final_name,
      category = final_category,
      status = 'approved',
      revision = final_revision,
      approved_meal_id = new_meal_id,
      reviewed_by = (select auth.uid()),
      reviewed_at = now()
  where id = suggestion_record.id;

  return new_meal_id;
end;
$$;

create or replace function public.reject_meal_suggestion(
  requested_suggestion_id uuid,
  rejection_comment text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  suggestion_record public.meal_suggestions%rowtype;
  clean_comment text;
begin
  clean_comment := trim(rejection_comment);
  if clean_comment = '' or length(clean_comment) > 128 then
    raise exception 'Rejection reason must be 1-128 characters';
  end if;
  select * into suggestion_record from public.meal_suggestions where id = requested_suggestion_id for update;
  if suggestion_record.id is null then raise exception 'Suggestion not found'; end if;
  if not public.is_household_admin(suggestion_record.household_id) then raise exception 'Household admin access required'; end if;
  if suggestion_record.status <> 'submitted' then raise exception 'Only submitted suggestions can be rejected'; end if;
  update public.meal_suggestions set status='rejected', reviewed_by=(select auth.uid()), reviewed_at=now() where id=suggestion_record.id;
  insert into public.meal_suggestion_comments(household_id,suggestion_id,author_id,body)
  values(suggestion_record.household_id,suggestion_record.id,(select auth.uid()),clean_comment);
end;
$$;

create or replace function public.withdraw_meal_suggestion(
  requested_suggestion_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  suggestion_record public.meal_suggestions%rowtype;
begin
  select * into suggestion_record
  from public.meal_suggestions
  where id = requested_suggestion_id
  for update;

  if suggestion_record.id is null then
    raise exception 'Suggestion not found';
  end if;
  if not public.is_household_member(suggestion_record.household_id) then
    raise exception 'Current household membership required';
  end if;
  if suggestion_record.suggested_by <> (select auth.uid()) then
    raise exception 'Only the submitting member can withdraw';
  end if;
  if suggestion_record.status not in ('submitted', 'returned') then
    raise exception 'Only submitted or returned suggestions can be withdrawn';
  end if;

  update public.meal_suggestions
  set status = 'withdrawn'
  where id = suggestion_record.id;
end;
$$;


-- ============================================================
-- RECIPE SUGGESTION RPCS
-- ============================================================
create or replace function public.create_recipe_suggestion(requested_household_id uuid,suggested_name text,suggested_ingredients text,suggested_method text,suggested_notes text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare new_id uuid; n text:=trim(suggested_name); i text:=trim(suggested_ingredients); m text:=trim(suggested_method); x text:=nullif(trim(suggested_notes),'');
begin
 if not public.is_household_member(requested_household_id) then raise exception 'Household membership required'; end if;
 if n='' or length(n)>64 then raise exception 'Recipe name must be 1-64 characters'; end if;
 if i='' or length(i)>4000 then raise exception 'Ingredients must be 1-4000 characters'; end if;
 if m='' or length(m)>8000 then raise exception 'Method must be 1-8000 characters'; end if;
 insert into public.recipe_suggestions(household_id,suggested_by,name,ingredients,method,notes)
 values(requested_household_id,(select auth.uid()),n,i,m,x) returning id into new_id;
 insert into public.recipe_suggestion_revisions(household_id,suggestion_id,revision,name,ingredients,method,notes,changed_by,change_kind)
 values(requested_household_id,new_id,1,n,i,m,x,(select auth.uid()),'member_submit');
 return new_id;
end;$$;

create or replace function public.return_recipe_suggestion(requested_suggestion_id uuid,review_comment text)
returns void language plpgsql security definer set search_path='' as $$
declare r public.recipe_suggestions%rowtype; c text:=trim(review_comment);
begin
 if c='' or length(c)>128 then raise exception 'Return comment must be 1-128 characters'; end if;
 select * into r from public.recipe_suggestions where id=requested_suggestion_id for update;
 if r.id is null then raise exception 'Suggestion not found'; end if;
 if not public.is_household_admin(r.household_id) then raise exception 'Household admin access required'; end if;
 if r.status<>'submitted' then raise exception 'Only submitted suggestions can be returned'; end if;
 update public.recipe_suggestions set status='returned',reviewed_by=(select auth.uid()),reviewed_at=now() where id=r.id;
 insert into public.recipe_suggestion_comments(household_id,suggestion_id,author_id,body) values(r.household_id,r.id,(select auth.uid()),c);
end;$$;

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

create or replace function public.reject_recipe_suggestion(requested_suggestion_id uuid,rejection_comment text)
returns void language plpgsql security definer set search_path='' as $$
declare r public.recipe_suggestions%rowtype; c text:=trim(rejection_comment);
begin
 select * into r from public.recipe_suggestions where id=requested_suggestion_id for update;
 if r.id is null or not public.is_household_admin(r.household_id) or r.status<>'submitted' then raise exception 'Recipe suggestion cannot be rejected'; end if;
 update public.recipe_suggestions set status='rejected',reviewed_by=(select auth.uid()),reviewed_at=now() where id=r.id;
 insert into public.recipe_suggestion_comments(household_id,suggestion_id,author_id,body) values(r.household_id,r.id,(select auth.uid()),c);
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

-- ============================================================
-- CATALOG AND CLEANUP RPCS
-- ============================================================

create or replace function public.set_household_gap(
  requested_household_id uuid,
  requested_gap integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_household_admin(requested_household_id) then
    raise exception 'Household admin access required';
  end if;
  if requested_gap is null or requested_gap < 0 or requested_gap > 13 then
    raise exception 'Meal repeat rule must be between 0 and 13 days';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'meal-plan:' || requested_household_id::text,
      0
    )
  );

  update public.households
  set gap = requested_gap
  where id = requested_household_id;

  if not found then
    raise exception 'Household not found';
  end if;
end;
$$;
create or replace function public.recycle_meal(requested_meal_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  meal_record public.meals%rowtype;
begin
  select * into meal_record
  from public.meals
  where id = requested_meal_id
  for update;

  if meal_record.id is null then
    raise exception 'Meal not found';
  end if;
  if not public.is_household_admin(meal_record.household_id) then
    raise exception 'Household admin access required';
  end if;
  if not meal_record.is_active then
    return;
  end if;

  update public.meals
  set is_active = false,
      recycled_at = now(),
      recycled_by = (select auth.uid())
  where id = meal_record.id;
end;
$$;

create or replace function public.restore_meal(requested_meal_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare m public.meals%rowtype;
begin
  select * into m from public.meals where id=requested_meal_id for update;
  if m.id is null then raise exception 'Meal not found'; end if;
  if not public.is_household_admin(m.household_id) then raise exception 'Household admin access required'; end if;
  if m.is_active then return; end if;
  if m.category='baby_meal'::public.meal_category and not exists (
    select 1 from public.households h where h.id=m.household_id and h.baby_meal_enabled
  ) then raise exception 'Enable Baby Meal before restoring this meal'; end if;
  update public.meals set is_active=true,recycled_at=null,recycled_by=null where id=m.id;
end;$$;

create or replace function public.recycle_recipe(requested_recipe_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipe_record public.recipes%rowtype;
begin
  select * into recipe_record
  from public.recipes
  where id = requested_recipe_id
  for update;
  if recipe_record.id is null then
    raise exception 'Recipe not found';
  end if;
  if not public.is_household_admin(recipe_record.household_id) then
    raise exception 'Household admin access required';
  end if;
  if not recipe_record.is_active then
    return;
  end if;
  update public.recipes
  set is_active = false,
      recycled_at = now(),
      recycled_by = (select auth.uid())
  where id = recipe_record.id;
end;
$$;
create or replace function public.restore_recipe(requested_recipe_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipe_record public.recipes%rowtype;
begin
  select * into recipe_record
  from public.recipes
  where id = requested_recipe_id
  for update;
  if recipe_record.id is null then
    raise exception 'Recipe not found';
  end if;
  if not public.is_household_admin(recipe_record.household_id) then
    raise exception 'Household admin access required';
  end if;
  if recipe_record.is_active then
    return;
  end if;
  update public.recipes
  set is_active = true,
      recycled_at = null,
      recycled_by = null
  where id = recipe_record.id;
end;
$$;
create or replace function public.permanently_delete_meal(requested_meal_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.meals%rowtype; deleted_selections integer:=0; deleted_suggestions integer:=0;
begin
  select * into m from public.meals where id=requested_meal_id for update;
  if m.id is null then raise exception 'Meal not found'; end if;
  if not public.is_household_admin(m.household_id) then raise exception 'Household admin access required'; end if;
  if m.is_active then raise exception 'Only a recycled meal can be permanently deleted'; end if;
  delete from public.meal_selections s where s.household_id=m.household_id and s.meal_id=m.id;
  get diagnostics deleted_selections=row_count;
  delete from public.meal_suggestions s where s.household_id=m.household_id and s.approved_meal_id=m.id;
  get diagnostics deleted_suggestions=row_count;
  delete from public.meals where id=m.id;
  return jsonb_build_object('id',m.id,'name',m.name,'selections',deleted_selections,'suggestions',deleted_suggestions);
end;$$;
create or replace function public.permanently_delete_recipe(requested_recipe_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.recipes%rowtype; deleted_suggestions integer:=0;
begin
  select * into r from public.recipes where id=requested_recipe_id for update;
  if r.id is null then raise exception 'Recipe not found'; end if;
  if not public.is_household_admin(r.household_id) then raise exception 'Household admin access required'; end if;
  if r.is_active then raise exception 'Only a recycled recipe can be permanently deleted'; end if;
  delete from public.recipe_suggestions s where s.household_id=r.household_id and s.approved_recipe_id=r.id;
  get diagnostics deleted_suggestions=row_count;
  delete from public.recipes where id=r.id;
  return jsonb_build_object('id',r.id,'name',r.name,'suggestions',deleted_suggestions);
end;$$;
create function public.clear_recycle_bin(requested_household_id uuid,requested_scope text default 'all')
returns jsonb language plpgsql security definer set search_path='' as $$
declare deleted_selections integer:=0; deleted_meal_suggestions integer:=0; deleted_recipe_suggestions integer:=0; deleted_meals integer:=0; deleted_recipes integer:=0;
begin
  if not public.is_household_admin(requested_household_id) then raise exception 'Household admin access required'; end if;
  if requested_scope not in ('meals','recipes','all') then raise exception 'Recycle-bin scope must be meals, recipes or all'; end if;
  if requested_scope in ('meals','all') then
    delete from public.meal_selections ms using public.meals m where m.household_id=requested_household_id and not m.is_active and ms.household_id=m.household_id and ms.meal_id=m.id;
    get diagnostics deleted_selections=row_count;
    delete from public.meal_suggestions s using public.meals m where m.household_id=requested_household_id and not m.is_active and s.household_id=m.household_id and s.approved_meal_id=m.id;
    get diagnostics deleted_meal_suggestions=row_count;
    delete from public.meals m where m.household_id=requested_household_id and not m.is_active;
    get diagnostics deleted_meals=row_count;
  end if;
  if requested_scope in ('recipes','all') then
    delete from public.recipe_suggestions s using public.recipes r where r.household_id=requested_household_id and not r.is_active and s.household_id=r.household_id and s.approved_recipe_id=r.id;
    get diagnostics deleted_recipe_suggestions=row_count;
    delete from public.recipes r where r.household_id=requested_household_id and not r.is_active;
    get diagnostics deleted_recipes=row_count;
  end if;
  return jsonb_build_object('scope',requested_scope,'meals',deleted_meals,'recipes',deleted_recipes,'selections',deleted_selections,'meal_suggestions',deleted_meal_suggestions,'recipe_suggestions',deleted_recipe_suggestions,'suggestions',deleted_meal_suggestions+deleted_recipe_suggestions);
end;$$;
create or replace function public.clear_suggestion_log(
  requested_household_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_meals integer := 0;
  deleted_recipes integer := 0;
begin
  if not public.is_household_admin(requested_household_id) then raise exception 'Household admin access required'; end if;
  delete from public.meal_suggestions s where s.household_id=requested_household_id and s.status in ('approved','rejected','withdrawn');
  get diagnostics deleted_meals = row_count;
  delete from public.recipe_suggestions s where s.household_id=requested_household_id and s.status in ('approved','rejected','withdrawn');
  get diagnostics deleted_recipes = row_count;
  return deleted_meals + deleted_recipes;
end;
$$;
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

-- ============================================================
-- FUNCTION PERMISSIONS
-- ============================================================

revoke all on function public.available_meals(uuid, public.meal_category, date) from public;
revoke all on function public.set_meal_selection(uuid, date, public.meal_category, uuid) from public;
revoke all on function public.clear_meal_selection(uuid, date, public.meal_category) from public;
revoke all on function public.create_meal_suggestion(uuid, text, public.meal_category) from public;
revoke all on function public.return_meal_suggestion(uuid, text) from public;
revoke all on function public.resubmit_meal_suggestion(uuid, text, public.meal_category, text) from public;
revoke all on function public.approve_meal_suggestion(uuid, text, public.meal_category) from public;
revoke all on function public.reject_meal_suggestion(uuid, text) from public;
revoke all on function public.withdraw_meal_suggestion(uuid) from public;
revoke all on function public.set_household_gap(uuid, integer) from public;
revoke all on function public.recycle_meal(uuid) from public;
revoke all on function public.restore_meal(uuid) from public;
revoke all on function public.recycle_recipe(uuid) from public;
revoke all on function public.restore_recipe(uuid) from public;
revoke all on function public.permanently_delete_meal(uuid) from public;
revoke all on function public.permanently_delete_recipe(uuid) from public;
revoke all on function public.clear_recycle_bin(uuid, text) from public;
revoke all on function public.clear_suggestion_log(uuid) from public;
revoke all on function public.clear_future_plans(uuid, date) from public;
revoke all on function public.available_meals_for_range(uuid, date, integer) from public;
revoke all on function public.get_meal_planner_range(uuid, date, integer) from public;
revoke all on function public.get_meal_planner_bootstrap(date, integer) from public;

grant execute on function public.available_meals(uuid, public.meal_category, date) to authenticated;
grant execute on function public.set_meal_selection(uuid, date, public.meal_category, uuid) to authenticated;
grant execute on function public.clear_meal_selection(uuid, date, public.meal_category) to authenticated;
grant execute on function public.create_meal_suggestion(uuid, text, public.meal_category) to authenticated;
grant execute on function public.return_meal_suggestion(uuid, text) to authenticated;
grant execute on function public.resubmit_meal_suggestion(uuid, text, public.meal_category, text) to authenticated;
grant execute on function public.approve_meal_suggestion(uuid, text, public.meal_category) to authenticated;
grant execute on function public.reject_meal_suggestion(uuid, text) to authenticated;
grant execute on function public.withdraw_meal_suggestion(uuid) to authenticated;
grant execute on function public.set_household_gap(uuid, integer) to authenticated;
grant execute on function public.recycle_meal(uuid) to authenticated;
grant execute on function public.restore_meal(uuid) to authenticated;
grant execute on function public.recycle_recipe(uuid) to authenticated;
grant execute on function public.restore_recipe(uuid) to authenticated;
grant execute on function public.permanently_delete_meal(uuid) to authenticated;
grant execute on function public.permanently_delete_recipe(uuid) to authenticated;
grant execute on function public.clear_recycle_bin(uuid, text) to authenticated;
grant execute on function public.clear_suggestion_log(uuid) to authenticated;
grant execute on function public.clear_future_plans(uuid, date) to authenticated;
grant execute on function public.available_meals_for_range(uuid, date, integer) to authenticated;
grant execute on function public.get_meal_planner_range(uuid, date, integer) to authenticated;
grant execute on function public.get_meal_planner_bootstrap(date, integer) to authenticated;


revoke all on function public.create_recipe_suggestion(uuid,text,text,text,text) from public;
revoke all on function public.return_recipe_suggestion(uuid,text) from public;
revoke all on function public.resubmit_recipe_suggestion(uuid,text,text,text,text,text) from public;
revoke all on function public.approve_recipe_suggestion(uuid,text,text,text,text) from public;
revoke all on function public.reject_recipe_suggestion(uuid,text) from public;
revoke all on function public.withdraw_recipe_suggestion(uuid) from public;
grant execute on function public.create_recipe_suggestion(uuid,text,text,text,text) to authenticated;
grant execute on function public.return_recipe_suggestion(uuid,text) to authenticated;
grant execute on function public.resubmit_recipe_suggestion(uuid,text,text,text,text,text) to authenticated;
grant execute on function public.approve_recipe_suggestion(uuid,text,text,text,text) to authenticated;
grant execute on function public.reject_recipe_suggestion(uuid,text) to authenticated;
grant execute on function public.withdraw_recipe_suggestion(uuid) to authenticated;

-- ============================================================
-- RLS, TABLE GRANTS, AND POLICIES
-- ============================================================

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.meals enable row level security;
alter table public.meal_selections enable row level security;
alter table public.meal_suggestions enable row level security;
alter table public.meal_suggestion_revisions enable row level security;
alter table public.meal_suggestion_comments enable row level security;
alter table public.recipes enable row level security;
alter table public.recipe_suggestions enable row level security;
alter table public.recipe_suggestion_revisions enable row level security;
alter table public.recipe_suggestion_comments enable row level security;

revoke all on public.households from anon, authenticated;
revoke all on public.household_members from anon, authenticated;
revoke all on public.meals from anon, authenticated;
revoke all on public.meal_selections from anon, authenticated;
revoke all on public.meal_suggestions from anon, authenticated;
revoke all on public.meal_suggestion_revisions from anon, authenticated;
revoke all on public.meal_suggestion_comments from anon, authenticated;
revoke all on public.recipes from anon, authenticated;
revoke all on public.recipe_suggestions from anon, authenticated;
revoke all on public.recipe_suggestion_revisions from anon, authenticated;
revoke all on public.recipe_suggestion_comments from anon, authenticated;

revoke all on sequence public.meal_suggestion_revisions_id_seq from anon, authenticated;
revoke all on sequence public.meal_suggestion_comments_id_seq from anon, authenticated;

grant select on public.households to authenticated;
grant select on public.household_members to authenticated;
grant select on public.meals to authenticated;
grant insert (household_id, category, name, created_by)
  on public.meals to authenticated;
grant update (name)
  on public.meals to authenticated;
grant select on public.meal_selections to authenticated;
grant select on public.meal_suggestions to authenticated;
grant select on public.meal_suggestion_revisions to authenticated;
grant select on public.meal_suggestion_comments to authenticated;
grant select, insert on public.recipes to authenticated;
grant update (name, ingredients, method, notes) on public.recipes to authenticated;
grant select on public.recipe_suggestions to authenticated;
grant select on public.recipe_suggestion_revisions to authenticated;
grant select on public.recipe_suggestion_comments to authenticated;

create policy "members read their households"
on public.households for select to authenticated
using (public.is_household_member(id));

create policy "members read household membership"
on public.household_members for select to authenticated
using (public.is_household_member(household_id));

create policy "members read household meals"
on public.meals for select to authenticated
using (public.is_household_member(household_id));

create policy "admins create household meals"
on public.meals for insert to authenticated
with check (
  public.is_household_admin(household_id)
  and created_by = (select auth.uid())
  and is_active = true
  and recycled_at is null
  and recycled_by is null
);

create policy "admins rename household meals"
on public.meals for update to authenticated
using (public.is_household_admin(household_id))
with check (public.is_household_admin(household_id));

create policy "members read household selections"
on public.meal_selections for select to authenticated
using (public.is_household_member(household_id));

create policy "members read household suggestions"
on public.meal_suggestions for select to authenticated
using (public.is_household_member(household_id));

create policy "members read suggestion revisions"
on public.meal_suggestion_revisions for select to authenticated
using (public.is_household_member(household_id));

create policy "members read suggestion comments"
on public.meal_suggestion_comments for select to authenticated
using (public.is_household_member(household_id));


create policy "members read household recipes" on public.recipes for select to authenticated using(public.is_household_member(household_id));
create policy "admins create household recipes" on public.recipes for insert to authenticated with check(public.is_household_admin(household_id) and created_by=(select auth.uid()));
create policy "admins edit household recipes" on public.recipes for update to authenticated using(public.is_household_admin(household_id)) with check(public.is_household_admin(household_id));
create policy "members read recipe suggestions" on public.recipe_suggestions for select to authenticated using(public.is_household_member(household_id));
create policy "members read recipe suggestion revisions" on public.recipe_suggestion_revisions for select to authenticated using(public.is_household_member(household_id));
create policy "members read recipe suggestion comments" on public.recipe_suggestion_comments for select to authenticated using(public.is_household_member(household_id));

-- Future public-schema objects created by postgres are opt-in, not exposed.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;

-- ============================================================
-- OPTIONAL BABY MEAL FEATURE
-- ============================================================
create or replace function public.validate_baby_meal_enabled()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.category='baby_meal'::public.meal_category and not exists (
    select 1 from public.households h where h.id=new.household_id and h.baby_meal_enabled
  ) then raise exception 'Baby Meal is disabled for this household'; end if;
  return new;
end;$$;
drop trigger if exists meals_validate_baby_meal on public.meals;
create trigger meals_validate_baby_meal before insert or update of category,household_id on public.meals for each row execute function public.validate_baby_meal_enabled();
drop trigger if exists suggestions_validate_baby_meal on public.meal_suggestions;
create trigger suggestions_validate_baby_meal before insert or update of category,household_id on public.meal_suggestions for each row execute function public.validate_baby_meal_enabled();
revoke all on function public.validate_baby_meal_enabled() from public;

create or replace function public.effective_meal_gap(requested_household_id uuid,requested_category public.meal_category)
returns integer language sql stable security definer set search_path='' as $$
 select case when requested_category='baby_meal'::public.meal_category then h.baby_meal_gap else h.gap end
 from public.households h where h.id=requested_household_id and (requested_category<>'baby_meal'::public.meal_category or h.baby_meal_enabled);
$$;
revoke all on function public.effective_meal_gap(uuid,public.meal_category) from public;
grant execute on function public.effective_meal_gap(uuid,public.meal_category) to authenticated;

create or replace function public.available_meals(requested_household_id uuid,requested_category public.meal_category,requested_date date)
returns table(id uuid,name text,category public.meal_category,currently_selected boolean)
language plpgsql stable security invoker set search_path='' as $$
declare household_gap integer;
begin
 if requested_date is null then raise exception 'Requested date is required'; end if;
 if not public.is_household_member(requested_household_id) then raise exception 'Household membership required'; end if;
 select public.effective_meal_gap(requested_household_id,requested_category) into household_gap;
 if household_gap is null then
   if requested_category='baby_meal'::public.meal_category then return; end if;
   raise exception 'Household not found';
 end if;
 return query select m.id,m.name,m.category,exists(select 1 from public.meal_selections cs where cs.household_id=requested_household_id and cs.service_date=requested_date and cs.category=requested_category and cs.meal_id=m.id)
 from public.meals m where m.household_id=requested_household_id and m.category=requested_category and m.is_active
 and (household_gap=0 or not exists(select 1 from public.meal_selections ps where ps.household_id=requested_household_id and ps.category=requested_category and ps.meal_id=m.id and ps.service_date between requested_date-household_gap and requested_date-1)
 or exists(select 1 from public.meal_selections cs where cs.household_id=requested_household_id and cs.service_date=requested_date and cs.category=requested_category and cs.meal_id=m.id))
 order by lower(m.name),m.name;
end;$$;

create or replace function public.set_meal_selection(requested_household_id uuid,requested_service_date date,requested_category public.meal_category,requested_meal_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare household_gap integer; cleared_dates jsonb:='[]'::jsonb;
begin
 if not public.is_household_member(requested_household_id) then raise exception 'Household membership required'; end if;
 if requested_service_date is null then raise exception 'Service date is required'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('meal-plan:'||requested_household_id::text,0));
 select public.effective_meal_gap(requested_household_id,requested_category) into household_gap;
 if household_gap is null then
   if requested_category='baby_meal'::public.meal_category then raise exception 'Baby Meal is disabled for this household'; end if;
   raise exception 'Household not found';
 end if;
 if not exists(select 1 from public.meals m where m.id=requested_meal_id and m.household_id=requested_household_id and m.category=requested_category and m.is_active) then raise exception 'Meal is unavailable or belongs to another household/category'; end if;
 if household_gap>0 and exists(select 1 from public.meal_selections ps where ps.household_id=requested_household_id and ps.category=requested_category and ps.meal_id=requested_meal_id and ps.service_date between requested_service_date-household_gap and requested_service_date-1) then raise exception 'This meal was planned within the previous % days',household_gap; end if;
 if household_gap>0 then
   with deleted_future as (delete from public.meal_selections fs where fs.household_id=requested_household_id and fs.category=requested_category and fs.meal_id=requested_meal_id and fs.service_date between requested_service_date+1 and requested_service_date+household_gap returning fs.service_date)
   select coalesce(jsonb_agg(service_date order by service_date),'[]'::jsonb) into cleared_dates from deleted_future;
 end if;
 insert into public.meal_selections(household_id,service_date,category,meal_id,updated_by,updated_at) values(requested_household_id,requested_service_date,requested_category,requested_meal_id,(select auth.uid()),now())
 on conflict(household_id,service_date,category) do update set meal_id=excluded.meal_id,updated_by=(select auth.uid()),updated_at=now();
 return jsonb_build_object('saved_date',requested_service_date,'cleared_dates',cleared_dates);
end;$$;

create or replace function public.available_meals_for_range(requested_household_id uuid,requested_start_date date,requested_days integer default 7)
returns table(service_date date,category public.meal_category,meal_id uuid,meal_name text,currently_selected boolean)
language plpgsql stable security invoker set search_path='' as $$
begin
 if requested_start_date is null then raise exception 'Requested start date is required'; end if;
 if requested_days is null or requested_days<1 or requested_days>31 then raise exception 'Requested days must be between 1 and 31'; end if;
 if not public.is_household_member(requested_household_id) then raise exception 'Household membership required'; end if;
 return query
 with household_settings as (select h.gap,h.baby_meal_gap,h.baby_meal_enabled from public.households h where h.id=requested_household_id),
 requested_dates as (select d::date service_date from generate_series(requested_start_date::timestamp,(requested_start_date+requested_days-1)::timestamp,interval '1 day') d),
 requested_slots as (select rd.service_date,c.category from requested_dates rd cross join unnest(enum_range(null::public.meal_category)) c(category) cross join household_settings hs where c.category<>'baby_meal'::public.meal_category or hs.baby_meal_enabled)
 select rs.service_date,rs.category,m.id,m.name,exists(select 1 from public.meal_selections cs where cs.household_id=requested_household_id and cs.service_date=rs.service_date and cs.category=rs.category and cs.meal_id=m.id)
 from requested_slots rs join public.meals m on m.household_id=requested_household_id and m.category=rs.category and m.is_active cross join household_settings hs
 where (case when rs.category='baby_meal'::public.meal_category then hs.baby_meal_gap else hs.gap end)=0
 or not exists(select 1 from public.meal_selections ps where ps.household_id=requested_household_id and ps.category=rs.category and ps.meal_id=m.id and ps.service_date between rs.service_date-(case when rs.category='baby_meal'::public.meal_category then hs.baby_meal_gap else hs.gap end) and rs.service_date-1)
 or exists(select 1 from public.meal_selections cs where cs.household_id=requested_household_id and cs.service_date=rs.service_date and cs.category=rs.category and cs.meal_id=m.id)
 order by rs.service_date,rs.category,lower(m.name),m.name;
end;$$;

create or replace function public.get_meal_planner_range(requested_household_id uuid,requested_start_date date,requested_days integer default 4)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare selections_json jsonb; availability_json jsonb; baby_enabled boolean;
begin
 if requested_start_date is null then raise exception 'Requested start date is required'; end if;
 if requested_days is null or requested_days<1 or requested_days>31 then raise exception 'Requested days must be between 1 and 31'; end if;
 if not public.is_household_member(requested_household_id) then raise exception 'Household membership required'; end if;
 select h.baby_meal_enabled into baby_enabled from public.households h where h.id=requested_household_id;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.service_date,r.category),'[]'::jsonb) into selections_json from (select ms.household_id,ms.service_date,ms.category,ms.meal_id,ms.updated_at,ms.updated_by from public.meal_selections ms where ms.household_id=requested_household_id and ms.service_date between requested_start_date and requested_start_date+requested_days-1 and (ms.category<>'baby_meal'::public.meal_category or baby_enabled)) r;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.service_date,r.category,lower(r.meal_name),r.meal_name),'[]'::jsonb) into availability_json from public.available_meals_for_range(requested_household_id,requested_start_date,requested_days) r;
 return jsonb_build_object('selections',selections_json,'available_meals',availability_json,'window',jsonb_build_object('start_date',requested_start_date,'days',requested_days));
end;$$;

create or replace function public.set_baby_meal_enabled(requested_household_id uuid,requested_enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.is_household_admin(requested_household_id) then raise exception 'Household admin access required'; end if;
 if requested_enabled is null then raise exception 'Enabled state is required'; end if;
 update public.households set baby_meal_enabled=requested_enabled where id=requested_household_id;
 if not found then raise exception 'Household not found'; end if;
end;$$;
create or replace function public.set_household_baby_meal_gap(requested_household_id uuid,requested_gap integer)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.is_household_admin(requested_household_id) then raise exception 'Household admin access required'; end if;
 if requested_gap is null or requested_gap<0 or requested_gap>13 then raise exception 'Baby Meal repeat rule must be between 0 and 13 days'; end if;
 update public.households set baby_meal_gap=requested_gap where id=requested_household_id;
 if not found then raise exception 'Household not found'; end if;
end;$$;

-- Bootstrap includes both feature settings.
create or replace function public.get_meal_planner_bootstrap(requested_start_date date,requested_days integer default 4)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare current_user_id uuid:=(select auth.uid()); membership_record public.household_members%rowtype; household_json jsonb; members_json jsonb; meals_json jsonb; planner_json jsonb; needs_attention boolean;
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
 return jsonb_build_object('household',household_json,'membership',jsonb_build_object('household_id',membership_record.household_id,'user_id',membership_record.user_id,'role',membership_record.role,'display_name',membership_record.display_name,'joined_at',membership_record.joined_at),'members',members_json,'meals',meals_json,'selections',planner_json->'selections','available_meals',planner_json->'available_meals','suggestions_need_attention',needs_attention,'window',planner_json->'window','generated_at',now());
end;$$;

-- Stale forms and direct API calls are rejected while Baby Meal is disabled.
create or replace function public.assert_meal_category_enabled(requested_household_id uuid,requested_category public.meal_category)
returns void language plpgsql stable security definer set search_path='' as $$
begin
 if requested_category='baby_meal'::public.meal_category and not exists(select 1 from public.households h where h.id=requested_household_id and h.baby_meal_enabled) then raise exception 'Baby Meal is disabled for this household'; end if;
end;$$;
revoke all on function public.assert_meal_category_enabled(uuid,public.meal_category) from public;
grant execute on function public.assert_meal_category_enabled(uuid,public.meal_category) to authenticated;

-- Add checks to existing suggestion RPCs by wrapping their entry through triggers and approval insert trigger.
-- The table triggers cover create/resubmit/approve because those operations insert/update meal_suggestions or meals.

revoke all on function public.set_baby_meal_enabled(uuid,boolean) from public;
revoke all on function public.set_household_baby_meal_gap(uuid,integer) from public;
grant execute on function public.set_baby_meal_enabled(uuid,boolean) to authenticated;
grant execute on function public.set_household_baby_meal_gap(uuid,integer) to authenticated;


commit;
