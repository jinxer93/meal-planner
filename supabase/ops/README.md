# Snapshot and restore

Ops-only tooling for taking a full data snapshot of the live project and
restoring it after a live test. Nothing here ships in the frontend bundle.

- **Export** uses the signed-in household admin and the publishable key. It is
  read-only and needs no service-role key or database password.
- **Restore** is a generated SQL file run in the Supabase SQL Editor as the
  database owner, inside one transaction.

The `test` and `deepseek` branches have the same data tables and columns, so a
snapshot from either works with the other. The upgrade only changes function
bodies and grants; it does not migrate data.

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
node scripts/db-export.mjs --label pre-deepseek --branch test --commit 224b6c2
```

The script prints the project host and signs in as the admin. It pages every
table (1000 rows per request), then writes:

```
%USERPROFILE%\meal-planner-backups\<timestamp>-pre-deepseek.json
%USERPROFILE%\meal-planner-backups\<timestamp>-pre-deepseek.json.sha256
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
   for the four identity tables);
6. resets those identity sequences;
7. verifies per-table row counts for the snapshot household;
8. commits.

Any failure rolls the whole restore back. The **dry-run** version ends in
`rollback` and skips sequence updates, so it can be run once as a rehearsal.

Run the SQL in the **Supabase SQL Editor as the database owner**. Never as
`anon` or `authenticated`.

## Live test and revert runbook

### Before deploying

1. Run `supabase/ops/live_schema.sql` and check the table/column/function
   output. Confirm both auth accounts still exist.
2. Export a snapshot:
   ```powershell
   node scripts/db-export.mjs --label pre-deepseek --branch test --commit 224b6c2
   ```
3. Generate the dry-run SQL and execute it in the SQL Editor. It should reach
   the row-count verification and roll back.
4. **Rehearse the real restore once:** rename a meal in the app, generate the
   commit SQL, run it, reload, and confirm the rename is gone and the counts
   match. Re-export if you want a fresh checkpoint afterwards.

### Deploy

5. Run `supabase/upgrades/2026-12-10.sql`, then deploy the `deepseek`
   frontend. Keep the quiet window short: the upgrade removes the one-argument
   `clear_future_plans`, so that action is unavailable to the old frontend
   until the new frontend is live.

### If you revert the code

6. Optionally export a `post-test` snapshot if the tested state is worth
   keeping.
7. Restore the `pre-deepseek` snapshot with the commit SQL. The upgraded schema
   is compatible; reload the app afterwards.
8. Redeploy the `test` frontend.
9. Run `supabase/ops/rollback_clear_future_plans.sql`, then verify sign-in,
   planner, suggestions and Clear Future Plans.
10. If you later redeploy deepseek, re-run section 3 of
    `supabase/upgrades/2026-12-10.sql` before deploying the frontend.

### If you keep the change

6. Export a `post-deepseek` snapshot and keep the pre-deploy snapshot until you
   are confident.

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

## Verification

The tooling was exercised against PGlite builds of both the `test` schema and
the `deepseek` baseline plus upgrade: export, mutate, generate, restore, and
compare every table. The dry-run, schema drift, missing-user and unexpected
table guards are covered by the same harness.
