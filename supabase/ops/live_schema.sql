-- Read-only schema check for the live project.
--
-- Run this in the Supabase SQL Editor before taking a snapshot and before
-- deploying the deepseek upgrade. Compare the output with the tables and
-- functions in the branch you are about to deploy.
--
-- No writes are performed.

select jsonb_pretty(
  jsonb_build_object(
    'public_tables', (
      select coalesce(jsonb_agg(t.tablename order by t.tablename), '[]'::jsonb)
      from pg_catalog.pg_tables t
      where t.schemaname = 'public'
    ),
    'tables', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('table', c.table_name, 'columns', c.columns)
          order by c.table_name
        ),
        '[]'::jsonb
      )
      from (
        select
          table_name,
          jsonb_agg(
            jsonb_build_object(
              'name', column_name,
              'type', data_type,
              'nullable', is_nullable,
              'default', column_default
            )
            order by ordinal_position
          ) as columns
        from information_schema.columns
        where table_schema = 'public'
        group by table_name
      ) c
    ),
    'functions', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'name', p.proname,
            'args', pg_get_function_identity_arguments(p.oid),
            'security_definer', p.prosecdef
          )
          order by p.proname, pg_get_function_identity_arguments(p.oid)
        ),
        '[]'::jsonb
      )
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
    )
  )
) as schema;
