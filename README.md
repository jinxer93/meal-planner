# Private Household Meal Planner

A minimal web based meal planner for two household members, deployed as a static Vite app on Vercel / Cloudflare Pages with Supabase Auth and Postgres.

## Features

- Separate remembered email/password login on each device
- Private household-scoped data enforced by Postgres RLS
- Rolling seven-day planner from any selected date
- Breakfast, lunch and dinner for every date
- Options omit meals selected in the same category during the previous six days
- Both household members can change selections
- Member meal suggestions with admin approval workflow
- Admin edit-and-approve, return comments, member reply and resubmission
- Admin meal catalog, rename, recycle bin and restore
- 64-character meal names and 128-character comments/replies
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
    ├── migrations/initial_schema.sql
    └── tests/database_tests.sql
```

## Windows users

See `WINDOWS_SETUP.md`. The project includes `setup-windows.ps1`, `start-windows.ps1`, and `start-windows.cmd`; Bash and WSL are not required.

## 1. Create Supabase project

1. Create a Supabase project.
2. Open **SQL Editor**.
3. Run `supabase/migrations/initial_schema.sql` as a fresh-install migration.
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

For each day, the app calls `available_meals()` separately for breakfast, lunch and dinner. The RPC returns all active meals in that category except meals used in the prior six calendar days. The current day's existing choice remains visible while editing.

This no-repeat behavior is intentionally advisory. Direct selection writes are household-scoped but do not enforce the six-day preference.

### Suggestion flow

```text
submitted -> approved
          -> returned -> submitted

submitted -> withdrawn
```

- Both roles can create suggestions.
- Only the submitter can edit their draft, revise a returned suggestion, reply, resubmit or withdraw.
- Only an admin can approve, edit-and-approve, or return with a comment.
- Suggestions, comments and revision tables are read-only to browser clients. Mutations use RPCs.

### Recycle bin

Meals are not hard-deleted. Admins use `delete_meal()` and `restore_meal()`. Recycled meals disappear from future options while historical selections and approval links remain intact.

## Security notes

- RLS is enabled on every exposed table.
- Unauthenticated users receive no table access.
- Authenticated users can read only their household rows.
- Selection audit data is set by a trigger.
- Admin-only catalog writes are enforced by column grants plus RLS.
- Privileged workflow functions use an empty `search_path` and fully qualified objects.
- Current membership is checked when a suggestion is submitted, resubmitted or withdrawn.
- Approved suggestion links are constrained to the same household and category.

## Verification checklist

1. Test with two physical devices or isolated browser profiles.
2. Confirm each device remembers its own login after a normal browser restart.
3. Confirm an unauthenticated REST call cannot read household data.
4. Confirm each date shows three independent slots.
5. Change the start date and verify exactly seven dates are recalculated.
6. Select a meal and verify it is omitted from the same category for the following six days.
7. Create, submit, return, reply, resubmit and approve a suggestion.
8. Confirm only the admin sees catalog creation, rename, recycle and restore actions.
9. Recycle a meal and verify historical selections still display its name.
10. Create a second test household and confirm cross-household reads and writes return no rows.

## Intentional first-release limits

- Household/account provisioning is admin-operated in Supabase.
- No public sign-up UI.
- No attachments, rich text, push notifications or general chat.
- No offline write queue.
- No real-time subscriptions; users see other-device changes on the next view refresh.
