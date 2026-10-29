$ErrorActionPreference = "Stop"

if (-not (Test-Path "node_modules")) {
  Write-Host "Dependencies are missing. Running setup first..." -ForegroundColor Yellow
  & "$PSScriptRoot\setup-windows.ps1"
}

if (-not (Test-Path ".env.local")) {
  Copy-Item ".env.example" ".env.local"
  Write-Host "Created .env.local. Add the Supabase values, then run this script again." -ForegroundColor Yellow
  exit 1
}

npm run dev
