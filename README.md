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

## Project layout

```
private-meal-planner/
├── index.html
├── package.json
├── vite.config.js
├── .env.example
├── src/
│   ├── main.js
│   ├── supabase.js
│   ├── date.js
│   ├── ui.js
│   └── styles.css
└── supabase/
    ├── migrations/20261210000000_baseline.sql
    ├── upgrades/2026-12-10.sql
    └── tests/database_tests.sql
```

## Windows users

See `WINDOWS_SETUP.md`. The project includes `setup-windows.ps1`, `start-windows.ps1`, and `start-windows.cmd`; Bash and WSL are not required.

## 1. Create Supabase project

1. Create a Supabase project.
2. Open **SQL Editor**.
3. Run `supabase/migrations/20261210000000_baseline.sql` as a fresh-install migration.
   For an existing database, do not run the baseline; apply only the files under `supabase/upgrades/`.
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

## App behavior

### Planner

The planner loads its window with two batched RPCs: `get_meal_planner_bootstrap()` for the first four days and `get_meal_planner_range()` when extending with **Plan Ahead**. The window starts at the device's local date and can grow to eight days.

The repeat rule is configurable per household from 0 to 13 days (and separately for Baby Meal when enabled). It is enforced by `set_meal_selection()`: a conflicting past selection raises an error, and conflicting future selections in the same category are cleared. The current slot's selection stays visible even if the meal has since been recycled.

### Suggestion flow

```text
submitted -> approved
          -> returned -> submitted
          -> rejected

submitted -> withdrawn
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
- No real-time subscriptions; users see other-device changes on the next view refresh.
- Fresh installs use the consolidated baseline; existing databases run only the upgrade scripts under `supabase/upgrades/`.
