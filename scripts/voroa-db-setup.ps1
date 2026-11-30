<#
Care Pathway: one-time database setup for the TEST environment (synthetic data only).

What it does, in plain words:
  1. Reads the administrator database address from your clipboard (you copy it in Voroa first).
  2. Makes up a strong random password for a LIMITED application login.
  3. Creates that login, prepares the database, and checks it is safe.
  4. Puts the APPLICATION's database address on your clipboard. It is never shown on screen.
     You paste it into Voroa as the DATABASE_URL setting of the web service.

Run it from the repository folder:  .\scripts\voroa-db-setup.ps1
#>
$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js is not installed. Install it first (winget install OpenJS.NodeJS.LTS), then reopen PowerShell." }
if (-not (Test-Path "node_modules")) { Write-Host "Installing the project's tools (first time only)..."; npm ci --silent | Out-Null }

Write-Host ""
Write-Host "Before you continue: in Voroa, click the black 'Copy new URL' button on the database page." -ForegroundColor Yellow
Read-Host "Press Enter once you have clicked it" | Out-Null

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
try {
  npm run --silent db:setup
  if ($LASTEXITCODE -ne 0) { throw "The setup reported a problem (see the lines above). Nothing has been copied to your clipboard." }

  $u = [System.Uri]::new($admin)
  $appUrl = "postgresql://${login}:${appPassword}@$($u.Host):$($u.Port)$($u.AbsolutePath)$($u.Query)"
  Set-Clipboard -Value $appUrl
  Write-Host ""
  Write-Host "DONE. The APPLICATION's database address is now on your clipboard (hidden)." -ForegroundColor Green
  Write-Host "Next: in Voroa, open the web service, Environment, add DATABASE_URL, press Ctrl+V to paste, and save." -ForegroundColor Green
  Write-Host "The administrator password is not needed again. Do not save either address anywhere else." -ForegroundColor Green
} finally {
  Remove-Item Env:ADMIN_DATABASE_URL, Env:APP_DB_PASSWORD, Env:APP_DB_LOGIN -ErrorAction SilentlyContinue
  $admin = $null; $appPassword = $null; $appUrl = $null
}
