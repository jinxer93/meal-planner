$ErrorActionPreference = "Stop"

Write-Host "Private Meal Planner - Windows setup" -ForegroundColor Green

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js was not found." -ForegroundColor Yellow
  Write-Host "Install the current Node.js LTS Windows installer from https://nodejs.org/en/download, reopen PowerShell, and run this script again."
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Host "npm was not found. Reinstall Node.js LTS with npm enabled." -ForegroundColor Red
  exit 1
}

Write-Host "Node: $(node --version)"
Write-Host "npm:  $(npm --version)"

if (-not (Test-Path ".env.local")) {
  Copy-Item ".env.example" ".env.local"
  Write-Host "Created .env.local from .env.example." -ForegroundColor Cyan
  Write-Host "Edit .env.local and add your Supabase URL and publishable key before starting the app." -ForegroundColor Yellow
}

Write-Host "Installing project dependencies..."
npm install

Write-Host "Checking the production build..."
npm run build

Write-Host "Setup complete." -ForegroundColor Green
Write-Host "Run .\start-windows.ps1 to start the development server."
