<#
Care Pathway: STORE an import on the TEST environment and see what is left for people to decide.
Run:  powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-imports.ps1
It asks for the service address, the test-login secret (hidden) and the path to a ZIP file.
The service needs TEST_LOGIN_SECRET, ALLOW_PATHWAY_CONTENT_STORAGE=true, and the database setup script run (migration 0005).
Storing keeps the ZIP's original in the test database. Only accepted uploads keep their original; a refused upload keeps its report only.
#>
$ErrorActionPreference = "Stop"
$base = (Read-Host "Service address, e.g. https://care-pathway.onvoroa.com").Trim().TrimEnd('/')
$sec = Read-Host "Test-login secret (hidden)" -AsSecureString
$secret = [System.Net.NetworkCredential]::new("", $sec).Password
$zipPath = (Read-Host "Path to the ZIP file to store").Trim().Trim('"')
if (-not (Test-Path -LiteralPath $zipPath)) { throw "File not found: $zipPath" }
$uploadName = ([IO.Path]::GetFileNameWithoutExtension($zipPath) -replace '[^A-Za-z0-9 _.-]', '_')

$tenantA = "a0000000-0000-4000-8000-000000000001"
$author = "a0000000-0000-4000-8000-0000000000a2"   # a synthetic author

function Send($method, $path, $headers, $json, $file) {
  $req = @{ Uri = "$base$path"; Method = $method; Headers = $headers; UseBasicParsing = $true }
  if ($json) { $req["Body"] = ($json | ConvertTo-Json -Compress); $req["ContentType"] = "application/json" }
  if ($file) { $req["InFile"] = $file; $req["ContentType"] = "application/zip" }
  try {
    $r = Invoke-WebRequest @req
    return [pscustomobject]@{ Status = [int]$r.StatusCode; Json = ($r.Content | ConvertFrom-Json) }
  } catch {
    $code = 0; $j = $null
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) { try { $j = $_.ErrorDetails.Message | ConvertFrom-Json } catch { } }
    return [pscustomobject]@{ Status = $code; Json = $j }
  }
}

Write-Host ""; Write-Host "Waking the service (the first request after a quiet period can take a few seconds)..."
for ($i = 0; $i -lt 12; $i++) { $h = Send "GET" "/healthz" @{} $null $null; if ($h.Status -eq 200) { break }; Start-Sleep -Seconds 5 }
if ($h.Status -ne 200) { throw "The service did not answer (status $($h.Status))." }

$login = Send "POST" "/v0/test/login" @{ "X-Test-Login-Secret" = $secret } @{ tenantId = $tenantA; userId = $author } $null
$secret = $null
if ($login.Status -eq 404) { throw "The test login is not enabled on this service (no TEST_LOGIN_SECRET)." }
if ($login.Status -ne 200) { throw "Sign-in failed (status $($login.Status)). Check the secret and that the database setup script has been run." }
$auth = @{ Authorization = "Bearer $($login.Json.accessToken)"; "X-Upload-Name" = $uploadName }

Write-Host ("Uploading {0} MB for storing..." -f [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 1))
$r = Send "POST" "/v0/imports" $auth $null $zipPath
if ($r.Status -eq 404) { throw "Stored imports are not enabled on this service (set ALLOW_PATHWAY_CONTENT_STORAGE=true and redeploy)." }
if ($r.Status -eq 413) { throw "The ZIP is larger than this environment accepts." }
if ($r.Status -eq 429) { throw "Another check is running. Try again in a minute." }
if ($r.Status -eq 503) { throw "The check could not be completed safely (it took too long or stopped). Nothing was stored; try again." }
if ($r.Status -ne 200 -and $r.Status -ne 201) { throw "Storing failed (status $($r.Status))." }
$imp = $r.Json.import

Write-Host ""
if ($r.Json.existing) { Write-Host "These exact bytes were stored before, so the earlier import is shown (nothing was checked again)." -ForegroundColor Yellow }
Write-Host ("Import:   {0}" -f $imp.id)
Write-Host ("Name:     {0}   status: {1}   original kept: {2}" -f $imp.uploadName, $imp.status, $imp.objectStored)
Write-Host ("Contents: {0} entries, {1} files; {2} Word files read; {3} package(s)" -f $imp.counts.entries, $imp.counts.files, $imp.documents, $imp.packages)

if ($imp.status -eq "accepted") {
  $d = Send "GET" "/v0/imports/$($imp.id)" $auth $null $null
  $p = $d.Json.progress
  Write-Host ""
  if ($p.ready) { Write-Host "READY: nothing is left to decide." -ForegroundColor Green }
  else { Write-Host ("LEFT TO DECIDE: {0} of {1} item(s) (hubs to confirm, links to settle, section conflicts, duplicates)" -f $p.open, $p.total) -ForegroundColor Yellow }
  $n = 0
  foreach ($i in (@($p.openItems) | Select-Object -First 25)) { $n++; Write-Host ("  {0}. [{1}] {2}" -f $n, $i.kind, $i.label) }
  if ($p.open -gt 25) { Write-Host ("  ... and {0} more" -f ($p.open - 25)) }
} else {
  Write-Host "This upload was refused, so its original was not kept and nothing can be decided on it. Fix the problems and upload again." -ForegroundColor Red
}

Write-Host ""; Write-Host "All stored imports:"
$l = Send "GET" "/v0/imports" $auth $null $null
foreach ($x in @($l.Json.imports)) { Write-Host ("  {0}  {1,-8} {2,-30} left to decide: {3}" -f $x.createdAt.Substring(0, 16), $x.status, $x.uploadName, $x.progress.open) }
