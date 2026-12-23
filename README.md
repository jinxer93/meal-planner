# Private Household Meal Planner

A minimal web based meal planner for two household members, deployed as a static Vite app on Vercel / Cloudflare Pages with Supabase Auth and Postgres.

## Features

- Separate remembered email/password login on each device
- Private household-scoped data enforced by Postgres RLS
- Planner for today plus up to seven future days (four initially, extendable once by four)
- Breakfast, lunch and dinner for every date, with an optional Baby Meal slot
- Configurable repeat rule (0–13 days) enforced on selection writes; conflicting future selections are cleared
- Both household members can change selections
- Member meal and recipe suggestions with admin approval workflow
- Admin edit-and-approve, return comments, member reply, rejection and resubmission
- Admin meal catalog and recipe catalog, rename/edit, recycle bin and restore
- 64-character names and 128-character comments/replies
- Mobile layout for Safari and Chromium
- Can be added to a phone's home screen, where it opens in its own window (an internet connection is still needed)

## Project layout

```
meal-planner/
├── index.html
├── public/
│   ├── _headers               # security headers (Cloudflare Pages)
│   ├── manifest.webmanifest   # app name, icons and colours for the home screen
│   └── icons/                 # browser tab and home-screen icons
├── assets/                    # source drawings of the home-screen icon
├── src/
│   ├── main.js                # session, bootstrap, background refresh
│   ├── shell.js               # login, tabs, footer, view loading
│   ├── planner.js             # planner view and selection saves
│   ├── manage.js              # Manage page
│   ├── meal-catalog.js        # meal lists, add, rename, recycle
│   ├── recipes.js             # recipes and recipe suggestions
│   ├── suggestions.js         # meal suggestions
│   ├── suggestion-core.js     # shared suggestion logic
│   ├── settings.js            # settings and housekeeping
│   ├── list-sync.js           # reloads Manage lists that changed elsewhere
│   ├── state.js, refresh.js   # shared state, cross-module refresh hooks
│   ├── supabase.js, date.js, ui.js, dialogs.js, theme.js, app-icon.js
│   └── styles.css
├── scripts/                   # snapshot export and restore, icon export
├── test/                      # unit tests (npm test)
├── browser-tests/             # tests in a real browser (npm run test:browser)
├── .github/workflows/ci.yml  # automatic checks on GitHub
└── supabase/
    ├── migrations/            # baseline, then later migrations
    ├── ops/                   # snapshot and restore guide
    └── tests/database_tests.sql
```

## Requirements

- Node.js 20.19+ or 22.12+
- A Supabase project

## 1. Create Supabase project

1. Create a Supabase project.
2. Open **SQL Editor**.
3. Run every file in `supabase/migrations/` in filename order.
   When updating an existing database, run only the migrations it does not have yet; never re-run the baseline.
4. Under **Authentication > Providers > Email**, enable email/password.
5. Under Auth configuration, disable public new-user sign-up after creating the two approved accounts.
6. Never place the service-role key in this frontend.

## 2. Create the two accounts

Create both users in **Authentication > Users**. Copy their UUIDs.

Run the bootstrap query below after replacing:

- `ADMIN_AUTH_USER_UUID`
- `MEMBER_AUTH_USER_UUID`
- Household and display names if desired

```sql
with new_household as (
  insert into public.households (
    name,
    max_members
  )
  values (
    'Home',
    2
  )
  returning id
)
insert into public.household_members (
  household_id,
  user_id,
  role,
  display_name
)
select
  id,
  'ADMIN_AUTH_USER_UUID'::uuid,
  'admin'::public.household_role,
  'User_1'
from new_household
union all
select
  id,
  'MEMBER_AUTH_USER_UUID'::uuid,
  'member'::public.household_role,
  'User_2'
from new_household;
```

## 3. Configure local environment

```cmd
copy .env.example .env.local
```

Set:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_OR_ANON_KEY
```

The publishable/anon key is intentionally used in the browser. RLS and grants protect the data. Do not use `service_role`.

## 4. Run locally

```cmd
npm install
npm run dev
```

Open the URL printed by Vite. Sign in using one of the two approved accounts.

## 5. Build

```cmd
npm run build
```

The static output is written to `dist/`.

### Checks

```bash
npm run format:check
npm run lint
npm test
npm run test:browser
npm run build
```

The browser tests open the built app in the installed Edge or Chrome, with a fake server in place of Supabase, so they never touch real data. They cover request counts, unsaved text, quick and late saves, messages and the cursor. When the app starts using a new database function, add it to `browser-tests/fake-server.js`.

GitHub Actions runs the same five on every push to `test` or `main` (`.github/workflows/ci.yml`). It reports problems but does not stop a Cloudflare deployment.

### Icons

The drawings are `assets/app-icon.svg`, `assets/app-icon-round.svg` (smaller dishes, for round Android icons) and `public/icons/tab.svg` (browser tab). The Plant choice in Settings uses `assets/app-icon-plant.svg`, `assets/app-icon-plant-round.svg` and `public/icons/plant/tab.svg`, with its own `public/manifest-plant.webmanifest`; keep the two manifests alike apart from the icon paths. After editing a drawing, run `npm run icons` to recreate the PNG files. It uses the installed Edge or Chrome.

## 6. Deploy to Cloudflare Pages

Connect the Git repository to Cloudflare Pages and configure:

- Framework preset: **Vite**
- Build command: `npm run build`
- Build output directory: `dist`
- Production branch: `main`
- Environment variables:
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_PUBLISHABLE_KEY`

Do not add a service-role key.

The security headers in `public/_headers` are applied by Cloudflare Pages only. Vercel ignores that file, so configure the same headers in `vercel.json` if you deploy there.

## Backup and restore

See [supabase/ops/README.md](supabase/ops/README.md) for exporting a data snapshot and restoring it.

## App behavior

### Planner

The planner loads its window with two batched RPCs: `get_meal_planner_bootstrap()` for the first four days and `get_meal_planner_range()` when extending with **Plan Ahead**. The window starts at the device's local date and can grow to eight days.

The repeat rule is configurable per household from 0 to 13 days (and separately for Baby Meal when enabled). Choices are saved with `save_meal_selection()`, which returns the updated plan for that meal category in the same request (requires `20261223010000_save_meal_selection.sql`; without it, the app saves and then reloads the plan). The rule is enforced by `set_meal_selection()`, which it calls: a conflicting past selection raises an error, and conflicting future selections in the same category are cleared. The message names the days affected, and those slots are outlined until they are filled or Plan is left. The current slot's selection stays visible even if the meal has since been recycled.

### Suggestion flow

```text
submitted -> approved
          -> returned -> submitted
          -> rejected

submitted or returned -> withdrawn
```

- Both roles can create meal and recipe suggestions.
- Only the submitter can revise a returned suggestion, reply, resubmit or withdraw.
- Only an admin can approve, edit-and-approve, return with a comment, or reject.
- Return reasons and admin edits are visible in the suggestion history.
- Suggestions, comments and revision tables are read-only to browser clients. Mutations use RPCs.

### Recycle bin

Recipes and meals are not hard-deleted from the catalog. Admins use `recycle_meal()`/`restore_meal()` and `recycle_recipe()`/`restore_recipe()`. Recycled items disappear from future options while historical selections, suggestions and approval links remain intact. Permanent deletion happens only from the recycle bin.

## Security notes

- RLS is enabled on every exposed table.
- Unauthenticated users receive no table access.
- Authenticated users can read only their household rows.
- Selection audit fields (`updated_by`, `updated_at`) are set by the RPCs, not a trigger.
- Admin-only catalog writes are enforced by column grants plus RLS.
- Privileged workflow functions use an empty `search_path` and fully qualified objects.
- Current membership is checked when meal or recipe suggestions are submitted, resubmitted or withdrawn.
- Recipe approval records admin edits in the revision history.
- Approved suggestion links are constrained to the same household and category.

## Verification checklist

1. Test with two physical devices or isolated browser profiles.
2. Confirm each device remembers its own login after a normal browser restart.
3. Confirm an unauthenticated REST call cannot read household data.
4. Confirm each date shows independent Breakfast, Lunch and Dinner slots (plus Baby Meal when enabled).
5. Use **Plan Ahead** once and verify the window grows from four to eight days.
6. Set the repeat rule, select a meal, and verify it is rejected or cleared according to the rule.
7. Create, submit, return, reply, resubmit, reject and approve meal and recipe suggestions.
8. Confirm only the admin sees catalog creation, rename/edit, recycle and restore actions.
9. Recycle a meal and verify historical selections still display its name.
10. Create a second test household and confirm cross-household reads and writes return no rows.
11. Clear Plans around local midnight and confirm today's plan is kept.

## Intentional first-release limits

- Household/account provisioning is admin-operated in Supabase.
- No public sign-up UI.
- No attachments, rich text, push notifications or general chat.
- No offline write queue.
- No past-date browsing or planner history before today.
- No real-time subscriptions. Changes from other devices load in the background when the app regains focus or a tab is opened, at most every 30 seconds. Recipes and suggestions are downloaded again only if they changed (requires `20261223000000_list_versions.sql`).
- Signing out affects only the current device.

## License

Copyright (C) 2026 Jinxer

Licensed under the [GNU General Public License v3.0](LICENSE).
