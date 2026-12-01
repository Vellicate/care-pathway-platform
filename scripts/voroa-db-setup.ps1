<#
Care Pathway: one-time database setup for the TEST environment (synthetic data only).

What it does, in plain words:
  1. Prepares the project's tools (always, so they are never out of date).
  2. Reads the administrator database address from your clipboard (you copy it in Voroa first).
  3. Makes up a strong random password for a LIMITED application login.
  4. Creates that login, prepares the database, and checks it is safe.
  5. Puts the APPLICATION's database address on your clipboard. It is never shown on screen.
     You paste it into Voroa as the DATABASE_URL setting of the web service.

Run it from anywhere:  powershell -ExecutionPolicy Bypass -File .\scripts\voroa-db-setup.ps1
IMPORTANT: when it asks you to press Enter, press Enter only. Do not paste anything.
#>
$ErrorActionPreference = "Stop"

# Always work from the repository folder (the folder above "scripts").
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js is not installed. Install it first (winget install OpenJS.NodeJS.LTS), then close and reopen PowerShell." }
  $major = [int]((node -v).Trim().TrimStart('v').Split('.')[0])
  if ($major -lt 22) { throw "Node.js $major is too old; version 22 or newer is needed. Update it (winget install OpenJS.NodeJS.LTS), then close and reopen PowerShell." }

  Write-Host "Preparing the project's tools (about a minute)..."
  npm ci --silent
  if ($LASTEXITCODE -ne 0) { throw "Installing the project's tools failed (see the lines above)." }
  if (-not (Test-Path (Join-Path $repo "node_modules\pg"))) { throw "The project's tools are incomplete after installing. Send the lines above to the project team." }

  Write-Host ""
  Write-Host "Before you continue: in Voroa, click the black 'Copy new URL' button on the database page." -ForegroundColor Yellow
  Write-Host "Then come back here and press Enter. PRESS ENTER ONLY. DO NOT PASTE ANYTHING." -ForegroundColor Yellow
  # Read as hidden input: even if something is pasted by mistake, it is not shown on screen.
  $null = Read-Host "Press Enter after clicking Copy new URL" -AsSecureString

  $admin = ((Get-Clipboard) -join "").Trim()
  if ($admin -notlike "postgresql://*") { throw "The clipboard does not hold the database address. Reset the password in Voroa, click Copy new URL, and run this script again." }
  Write-Host ("Administrator address found: " + ($admin -replace ':[^:@/]+@', ':*****@'))

  # 32-character random password, letters and digits only (no characters that need special handling in a URL).
  $chars = [char[]]"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $appPassword = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
  $login = "care_app_login"

  $env:ADMIN_DATABASE_URL = $admin
  $env:APP_DB_PASSWORD = $appPassword
  $env:APP_DB_LOGIN = $login
  $env:SEED_SYNTHETIC = "true"   # test tier only: adds obviously synthetic tenants and users
  try {
    npm run --silent db:setup
    if ($LASTEXITCODE -ne 0) { throw "The setup reported a problem (see the lines above). Nothing has been copied to your clipboard." }

    $u = [System.Uri]::new($admin)
    $appUrl = "postgresql://${login}:${appPassword}@$($u.Host):$($u.Port)$($u.AbsolutePath)$($u.Query)"
    Set-Clipboard -Value $appUrl
    # Short fingerprint of the new password (first 6 hex characters of its SHA-256). The running service logs the same
    # code when it holds the same password, so you can check the paste worked without ever seeing the password.
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fp = (($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($appPassword)) | ForEach-Object { $_.ToString("x2") }) -join "").Substring(0, 6)
    Write-Host ""
    Write-Host "DONE. The APPLICATION's database address is now on your clipboard (hidden)." -ForegroundColor Green
    Write-Host "Next: in Voroa, open the web service, Environment, add a variable named APP_DATABASE_URL, press Ctrl+V to paste, and save." -ForegroundColor Green
    Write-Host "(Use the name APP_DATABASE_URL, not DATABASE_URL: the platform may fill DATABASE_URL in by itself.)" -ForegroundColor Green
    Write-Host "Application password fingerprint: $fp  (the service log shows the same code if the paste worked)" -ForegroundColor Green
    Write-Host "The administrator password is not needed again. Do not save either address anywhere else." -ForegroundColor Green
  } finally {
    Remove-Item Env:ADMIN_DATABASE_URL, Env:APP_DB_PASSWORD, Env:APP_DB_LOGIN, Env:SEED_SYNTHETIC -ErrorAction SilentlyContinue
    $admin = $null; $appPassword = $null; $appUrl = $null
  }
} finally {
  Pop-Location
}
