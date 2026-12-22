# Windows setup

You do not need Bash, `cp`, WSL, Docker, Python, Visual Studio, PostgreSQL, or the Supabase CLI for the normal setup.

## Required installs

1. **Node.js LTS for Windows (64-bit MSI)**. npm is included.
2. A browser such as Chromium or Firefox.
3. A Supabase account/project.
4. A Web Host if you wish to deploy.

Optional:

- Git for Windows, if deploying from a GitHub repository.

## PowerShell setup

1. Extract the ZIP, for example to:

```
C:\Projects\meal-planner
```

2. Open that folder in File Explorer.
3. Right-click empty space and choose **Open in Terminal**, or type `powershell` in the Explorer address bar.
4. Verify Node and npm:

```powershell
node --version
npm --version
```

5. If PowerShell blocks local scripts, run this once for the current window only:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

6. Run the included setup script:

```powershell
.\setup-windows.ps1
```

7. Open `.env.local` in Notepad or VS Code and replace the placeholders:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_OR_ANON_KEY
```

8. Start the app:

```powershell
.\start-windows.ps1
```

You can also double-click `start-windows.cmd`. The development URL is normally printed as `http://localhost:5173`.

## Manual PowerShell commands

These are the Windows equivalents of the earlier shell commands:

```powershell
Expand-Archive .\meal-planner.zip -DestinationPath .
Set-Location .\meal-planner
Copy-Item .env.example .env.local
notepad .env.local
npm install
npm run build
npm run dev
```

Stop the development server with `Ctrl+C`.

## Supabase database setup

No local PostgreSQL installation is necessary.

1. Sign in to the Supabase Dashboard.
2. Open your project, then **SQL Editor**.
3. Open `supabase\migrations\20261210000000_baseline.sql` in Notepad or VS Code.
4. Copy all SQL into the SQL Editor and run it once on a fresh project.
   Then run the later files in `supabase\migrations\` in filename order.
   For an existing database, do not run the baseline; see `README.md` section 1.
5. Create the two users under **Authentication > Users**.
6. Copy their UUIDs.
7. Edit and run the bootstrap query in `README.md` section 2. It is not stored at the bottom of the migration.
8. Disable public sign-up after the two accounts exist.

## Dependency list

`npm install` downloads exactly the dependencies declared in `package.json`:

Runtime:

- `@supabase/supabase-js`

Development/build:

- `vite`
- `@biomejs/biome` (formatter)

Their transitive packages are installed automatically. Do not download them individually.

## Cloudflare Pages deployment

From Cloudflare Pages, connect the Git repository and use:

```
Framework preset: Vite
Build command: npm run build
Output directory: dist
```

Set these Cloudflare environment variables:

```
VITE_SUPABASE_URL
VITE_SUPABASE_PUBLISHABLE_KEY
```

Never put a Supabase service-role key in the frontend or Cloudflare Pages build variables.

## Common Windows issues

### `node` or `npm` is not recognized

Close all PowerShell/Command Prompt windows after installing Node.js, then open a new one. If it still fails, restart Windows and verify that `C:\Program Files\nodejs\` is on PATH.

### `running scripts is disabled on this system`

Use the process-only policy, which ends when the terminal closes:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

Or use `start-windows.cmd`, which does not require PowerShell script execution.

### npm network/proxy errors

On a managed corporate network, npm may need the organization's proxy or certificate configuration. Do not disable TLS verification. Try the same commands on an unrestricted connection or ask IT for the approved npm registry/proxy settings.

### Port 5173 is already used

Vite will usually select another port and print it. To specify one:

```powershell
npm run dev -- --port 5174
```
