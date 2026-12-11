-- Read-only snapshot export.
--
-- Run this in the Supabase SQL Editor, copy the single JSON cell under
-- "snapshot", and save it as a .json file. Then run:
--
--   node scripts/db-restore-sql.mjs "<saved-file>" --dry-run
--
-- The local exporter (scripts/db-export.mjs) is usually easier, but this query
-- is the fallback and also covers every household in the project.
--
-- No writes are performed.

with snapshot as (
  select jsonb_build_object(
    'format', 'meal-planner-snapshot',
    'version', 1,
    'label', 'sql-editor',
    'captured_at', now(),
    'source', jsonb_build_object(
      'host', 'supabase-sql-editor',
      'branch', null,
      'commit', null
    ),
    'counts', jsonb_build_object(
      'households', (select count(*) from public.households),
      'household_members', (select count(*) from public.household_members),
      'meals', (select count(*) from public.meals),
      'recipes', (select count(*) from public.recipes),
      'meal_selections', (select count(*) from public.meal_selections),
      'meal_suggestions', (select count(*) from public.meal_suggestions),
      'meal_suggestion_revisions', (select count(*) from public.meal_suggestion_revisions),
      'meal_suggestion_comments', (select count(*) from public.meal_suggestion_comments),
      'recipe_suggestions', (select count(*) from public.recipe_suggestions),
      'recipe_suggestion_revisions', (select count(*) from public.recipe_suggestion_revisions),
      'recipe_suggestion_comments', (select count(*) from public.recipe_suggestion_comments)
    ),
    'tables', jsonb_build_object(
      'households', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.households t
      ),
      'household_members', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.household_id, t.user_id), '[]'::jsonb)
        from public.household_members t
      ),
      'meals', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.meals t
      ),
      'recipes', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.recipes t
      ),
      'meal_selections', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.household_id, t.service_date, t.category), '[]'::jsonb)
        from public.meal_selections t
      ),
      'meal_suggestions', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.meal_suggestions t
      ),
      'meal_suggestion_revisions', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.meal_suggestion_revisions t
      ),
      'meal_suggestion_comments', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.meal_suggestion_comments t
      ),
      'recipe_suggestions', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.recipe_suggestions t
      ),
      'recipe_suggestion_revisions', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.recipe_suggestion_revisions t
      ),
      'recipe_suggestion_comments', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
        from public.recipe_suggestion_comments t
      )
    )
  ) as document
)
select jsonb_pretty(document) as snapshot
from snapshot;
