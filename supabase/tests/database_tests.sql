-- Database verification script
-- Run in a non-production Supabase project after the migration.
-- Replace UUID placeholders before running relevant blocks.
-- This file is intentionally non-destructive unless a block is uncommented.

-- 1. Confirm RLS is enabled.
select relname, relrowsecurity
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in (
    'households','household_members','meals','meal_selections',
    'meal_suggestions','meal_suggestion_revisions','meal_suggestion_comments',
    'recipes','recipe_suggestions','recipe_suggestion_revisions',
    'recipe_suggestion_comments'
  )
order by relname;

-- Expected: relrowsecurity = true for every row.

-- 2. Confirm authenticated has no direct write privilege on suggestion tables.
select
  has_table_privilege('authenticated','public.meal_suggestions','insert,update,delete')
    as meal_suggestions_direct_write,
  has_table_privilege('authenticated','public.meal_suggestion_revisions','insert,update,delete')
    as meal_revisions_direct_write,
  has_table_privilege('authenticated','public.meal_suggestion_comments','insert,update,delete')
    as meal_comments_direct_write,
  has_table_privilege('authenticated','public.recipe_suggestions','insert,update,delete')
    as recipe_suggestions_direct_write,
  has_table_privilege('authenticated','public.recipe_suggestion_revisions','insert,update,delete')
    as recipe_revisions_direct_write,
  has_table_privilege('authenticated','public.recipe_suggestion_comments','insert,update,delete')
    as recipe_comments_direct_write;

-- Expected: all false.

-- 3. Confirm meal write surface is restricted.
select
  has_column_privilege('authenticated','public.meals','name','update') as can_rename,
  has_column_privilege('authenticated','public.meals','created_by','update') as can_change_creator,
  has_column_privilege('authenticated','public.meals','updated_at','update') as can_change_timestamp,
  has_table_privilege('authenticated','public.meals','delete') as can_hard_delete;

-- Expected: true, false, false, false.

-- 4. Confirm sequence access is absent.
select
  has_sequence_privilege('authenticated','public.meal_suggestion_revisions_id_seq','usage')
    as meal_revisions_sequence_usage,
  has_sequence_privilege('authenticated','public.meal_suggestion_comments_id_seq','usage')
    as meal_comments_sequence_usage,
  has_sequence_privilege('authenticated','public.recipe_suggestion_revisions_id_seq','usage')
    as recipe_revisions_sequence_usage,
  has_sequence_privilege('authenticated','public.recipe_suggestion_comments_id_seq','usage')
    as recipe_comments_sequence_usage;

-- Expected: all false.

-- 5. Confirm expected RPCs exist with the current signatures.
select p.proname, p.prosecdef, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (
    'available_meals','available_meals_for_range',
    'get_meal_planner_range','get_meal_planner_bootstrap',
    'set_meal_selection','clear_meal_selection','save_meal_selection',
    'create_meal_suggestion','return_meal_suggestion','resubmit_meal_suggestion',
    'approve_meal_suggestion','reject_meal_suggestion','withdraw_meal_suggestion',
    'create_recipe_suggestion','return_recipe_suggestion','resubmit_recipe_suggestion',
    'approve_recipe_suggestion','reject_recipe_suggestion','withdraw_recipe_suggestion',
    'set_household_gap','set_baby_meal_enabled','set_household_baby_meal_gap',
    'recycle_meal','restore_meal','recycle_recipe','restore_recipe',
    'permanently_delete_meal','permanently_delete_recipe',
    'clear_recycle_bin','clear_suggestion_log','clear_future_plans'
  )
order by p.proname, args;

-- Expected:
--   available_meals and available_meals_for_range are security invoker (false);
--   get_meal_planner_range, get_meal_planner_bootstrap, clear_future_plans and
--   the workflow/admin RPCs are security definer (true).
--   clear_future_plans has (uuid, date) and always uses the supplied local date
--   for the "today" boundary.

-- 6. Confirm anon cannot execute any app function.
select p.oid::regprocedure as callable_by_anon
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and not exists (
    select 1 from pg_depend d
    where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
  )
  and has_function_privilege('anon', p.oid, 'execute');

-- Expected: no rows (requires 20261222000000_hardening.sql).

-- 7. Confirm the recipe insert surface is restricted.
select
  has_column_privilege('authenticated','public.recipes','name','insert') as can_add_recipe,
  has_column_privilege('authenticated','public.recipes','is_active','insert') as can_set_active,
  has_column_privilege('authenticated','public.recipes','created_at','insert') as can_set_created_at;

-- Expected: true, false, false (requires 20261222000000_hardening.sql).

-- 8. Confirm the planner bootstrap returns list versions.
select pg_get_functiondef('public.get_meal_planner_bootstrap(date,integer)'::regprocedure)
  like '%versions_json%' as has_list_versions;

-- Expected: true (requires 20261223000000_list_versions.sql).

-- 9. Manual authenticated/JWT tests should cover:
--    a. anon cannot SELECT any table.
--    b. household A cannot read/write household B.
--    c. member cannot insert/update approved meals or recipes.
--    d. member cannot invoke admin approval/recycle/settings RPCs.
--    e. removed member cannot submit/resubmit/withdraw an old meal or recipe suggestion.
--    f. selection writes set updated_by and updated_at inside the RPCs.
--    g. case-only duplicate meal names fail within one household/category.
--    h. the same meal name may exist in different categories.
--    i. approved suggestion meal matches household and category.
--    j. a third member fails when max_members is 2.
--    k. a recipe suggestion is submitted, returned with a reason, edited and
--       resubmitted by its author, then approved; the revision history shows
--       member_submit, member_resubmit and admin_edit_approve rows when the
--       admin changes a field.
--    l. a member who has left the household cannot resubmit or withdraw a
--       recipe suggestion (current membership is checked).
--    m. clear_future_plans(household, local_today) deletes only service_date
--       after the supplied date, while today's selections are kept.
