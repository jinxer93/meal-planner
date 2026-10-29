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
    'meal_suggestions','meal_suggestion_revisions',
    'meal_suggestion_comments'
  )
order by relname;

-- Expected: relrowsecurity = true for every row.

-- 2. Confirm authenticated has no direct write privilege on suggestion tables.
select
  has_table_privilege('authenticated','public.meal_suggestions','insert,update,delete')
    as suggestions_direct_write,
  has_table_privilege('authenticated','public.meal_suggestion_revisions','insert,update,delete')
    as revisions_direct_write,
  has_table_privilege('authenticated','public.meal_suggestion_comments','insert,update,delete')
    as comments_direct_write;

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
    as revisions_sequence_usage,
  has_sequence_privilege('authenticated','public.meal_suggestion_comments_id_seq','usage')
    as comments_sequence_usage;

-- Expected: both false.

-- 5. Confirm expected RPCs exist.
select proname, prosecdef
from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in (
    'available_meals','create_meal_suggestion',
    'edit_meal_suggestion_draft','submit_meal_suggestion',
    'return_meal_suggestion','resubmit_meal_suggestion',
    'approve_meal_suggestion','withdraw_meal_suggestion',
    'recycle_meal','restore_meal'
  )
order by proname;

-- Expected: available_meals is security invoker (false); workflow RPCs are
-- security definer (true).

-- 6. Manual authenticated/JWT tests should cover:
--    a. anon cannot SELECT any table.
--    b. household A cannot read/write household B.
--    c. member cannot insert/update approved meals.
--    d. member cannot invoke admin approval/recycle RPCs.
--    e. removed member cannot submit/resubmit/withdraw an old suggestion.
--    f. updated_by and updated_at are database-assigned on selection writes.
--    g. case-only duplicate meal names fail within one household/category.
--    h. the same meal name may exist in different categories.
--    i. approved suggestion meal matches household and category.
--    j. a third member fails when max_members is 2.
