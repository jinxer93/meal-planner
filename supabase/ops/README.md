# Snapshot and restore

Ops-only tooling for taking a full data snapshot of the live project and
restoring it after a live test. Nothing here ships in the frontend bundle.

- **Export** uses the signed-in household admin and the publishable key. It is
  read-only and needs no service-role key or database password.
- **Restore** is a generated SQL file run in the Supabase SQL Editor as the
  database owner, inside one transaction.

The files under `supabase/upgrades/` and the hardening migration change only
functions and grants, so snapshots taken before or after them are
interchangeable.

## What is included

- `households`, `household_members`
- `meals`, `recipes` (including recycled rows)
- `meal_selections`
- `meal_suggestions`, revisions, comments
- `recipe_suggestions`, revisions, comments

Exact ids, timestamps, statuses, revisions and approval links are preserved.

**Not included:** auth accounts and passwords, per-user theme (localStorage),
function definitions/grants, hosting configuration, or Supabase project
settings. The two existing auth accounts must stay in place; the restore aborts
if the snapshot references a user id that no longer exists.

## Requirements

- `.env.local` already contains `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_PUBLISHABLE_KEY` (the same values as the app).
- Node 20+ and the repo dependencies installed.
- A household admin email/password for the live project.

Snapshots contain personal data. Keep them outside the repo (the default is
`%USERPROFILE%\meal-planner-backups\`) and do not commit them.

## Export

```powershell
node scripts/db-export.mjs --label pre-deploy
```

The script prints the project host and signs in as the admin. It pages every
table (1000 rows per request), then writes:

```
%USERPROFILE%\meal-planner-backups\<timestamp>-pre-deploy.json
%USERPROFILE%\meal-planner-backups\<timestamp>-pre-deploy.json.sha256
```

Use `--out <file>` to choose a location, and `--allow-empty` only for a
genuinely empty project.

### SQL Editor fallback

If you prefer not to run the exporter, run `supabase/ops/export.sql` in the SQL
Editor and copy the single `snapshot` cell into a `.json` file. This also
captures every household in the project; the admin exporter shows the rows
visible to the signed-in household.

## Generate a restore script

```powershell
node scripts/db-restore-sql.mjs "<snapshot.json>" --dry-run
node scripts/db-restore-sql.mjs "<snapshot.json>"
```

Output defaults to `restore-<snapshot>.sql` next to the snapshot. The generated
script:

1. starts one transaction and sets a statement timeout;
2. checks that every expected public table and every snapshot column exists;
3. checks that every referenced `auth.users` id still exists;
4. deletes the snapshot households' rows, children first;
5. re-inserts parents first with the original ids (`overriding system value`
   for the four identity tables), with row-rule triggers paused so that, for
   example, saved Baby Meals restore while Baby Meal is disabled;
6. resets those identity sequences;
7. verifies per-table row counts for the snapshot household;
8. commits.

Any failure rolls the whole restore back. The **dry-run** version ends in
`rollback` and skips sequence updates, so it can be run once as a rehearsal.

Run the SQL in the **Supabase SQL Editor as the database owner**. Never as
`anon` or `authenticated`.

## Deploy and revert runbook

### Before deploying a database change

1. Run `supabase/ops/live_schema.sql` and check the table/column/function
   output. Confirm both auth accounts still exist.
2. Export a snapshot with `--label pre-deploy`.
3. Generate the dry-run SQL and execute it in the SQL Editor. It should reach
   the row-count verification and roll back.

### Deploy

4. Run the new migration, then `supabase/tests/database_tests.sql`, then deploy
   the frontend.

### Revert

5. Optionally export a `post-test` snapshot if the tested state is worth keeping.
6. Restore the `pre-deploy` snapshot with the commit SQL if data must go back.
7. Redeploy the previous frontend. If it predates
   `supabase/upgrades/2026-12-10.sql`, also run
   `supabase/ops/rollback_clear_future_plans.sql`; re-run section 3 of that
   upgrade before deploying a current frontend again.

## Restore limitations

- Data only: function definitions and grants are handled by the upgrade and the
  rollback file. A full database rollback still relies on Supabase backups or
  PITR.
- Auth users are not modified. Deleting and recreating an account changes its
  UUID and the restore will refuse to run until the ids are reconciled.
- Restoring an old snapshot into a future schema with extra `public` tables is
  refused by design. Update the tooling or rerun with `--allow-extra-tables`
  after reviewing the new tables.
- The exporter reads tables sequentially; take snapshots during a quiet moment.
  The SQL Editor fallback is a single consistent query.
