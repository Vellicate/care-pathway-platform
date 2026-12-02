<#
Care Pathway: check a ZIP with the importer's safe intake on the TEST environment. Nothing is stored or changed.
Run:  powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-import.ps1
It asks for the service address, the test-login secret (hidden) and the path to a ZIP file on your computer.
Needs TEST_LOGIN_SECRET set on the service and the database setup script run (it signs in as a synthetic author).
#>
$ErrorActionPreference = "Stop"
$base = (Read-Host "Service address, e.g. https://care-pathway.onvoroa.com").Trim().TrimEnd('/')
$sec = Read-Host "Test-login secret (hidden)" -AsSecureString
$secret = [System.Net.NetworkCredential]::new("", $sec).Password
$zipPath = (Read-Host "Path to the ZIP file to check").Trim().Trim('"')
if (-not (Test-Path -LiteralPath $zipPath)) { throw "File not found: $zipPath" }
$mb = [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 1)
# The ZIP's own name (ASCII only, without .zip) lets files at the top of the ZIP be treated as one package.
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

Write-Host "Uploading $mb MB for checking..."
$r = Send "POST" "/v0/imports/check" @{ Authorization = "Bearer $($login.Json.accessToken)"; "X-Upload-Name" = $uploadName } $null $zipPath
if ($r.Status -eq 404) { throw "The importer check is not available on this service (older code)." }
if ($r.Status -eq 413) { throw "The ZIP is larger than this environment accepts." }
if ($r.Status -eq 429) { throw "Another check is running. Try again in a minute." }
if ($r.Status -ne 200) { throw "The check failed (status $($r.Status))." }
$j = $r.Json

Write-Host ""
Write-Host ("SHA-256:  " + $j.sha256)
Write-Host ("Contents: {0} entries, {1} files; {2} would be imported, {3} ignored" -f $j.counts.entries, $j.counts.files, $j.counts.accepted, $j.counts.ignored)
Write-Host ("Sandbox:  {0} ms, network isolated: {1}" -f $j.sandbox.durationMs, $j.sandbox.networkIsolated)
Write-Host ""
if ($j.accepted) {
  Write-Host "RESULT: ACCEPTED. This upload passes the safety checks." -ForegroundColor Green
  if ($j.documents) {
    $docs = @($j.documents)
    $dd = 0; $tfc = 0; $ln = 0; $im = 0
    foreach ($d in $docs) { $dd += $d.stats.dropdowns + $d.stats.lateralitySelectors; $tfc += $d.stats.textFields; $ln += $d.stats.links.relative + $d.stats.links.absolute + $d.stats.links.anchor + $d.stats.links.external; $im += $d.stats.images }
    Write-Host ("          The {0} Word file(s) were read: {1} dropdowns, {2} text fields, {3} links, {4} pictures." -f $docs.Count, $dd, $tfc, $ln, $im)
  }
}
else { Write-Host ("RESULT: REFUSED. {0} problem(s) to fix before this can be imported." -f @($j.refusals).Count) -ForegroundColor Red }
function ShowList($title, $items) {
  $items = @($items)
  if ($items.Count -eq 0) { return }
  Write-Host ""; Write-Host ("{0} ({1})" -f $title, $items.Count)
  $n = 0
  foreach ($i in ($items | Select-Object -First 40)) { $n++; Write-Host ("  {0}. {1}" -f $n, $i.message) }
  if ($items.Count -gt 40) { Write-Host ("  ... and {0} more" -f ($items.Count - 40)) }
}
if ($j.accepted -and $j.analysis) {
  $a = $j.analysis; $c = $a.links.counts
  Write-Host ""; Write-Host ("HUBS: {0} package(s); {1} need you to confirm the proposed hub" -f @($a.packages).Count, $a.hubsNeedingConfirmation)
  foreach ($pk in @($a.packages)) {
    $mark = if ($pk.hub.needsConfirmation) { "CONFIRM " } else { "ok      " }
    $hubName = if ($pk.hub.hub) { ($pk.hub.hub -split '/')[-1] } elseif ($pk.hub.rule -eq "library") { "(shared library, no hub)" } else { "(none)" }
    Write-Host ("  {0}{1} -> {2}" -f $mark, $pk.name, $hubName)
  }
  $lib = $a.library
  Write-Host ("SHARED SECTIONS: {0} reused unchanged, {1} conflicts (same name, different content), {2} drawing-versus-form names kept apart, {3} duplicate group(s) under different names" -f @($lib.reuse).Count, @($lib.conflicts).Count, @($lib.separateLibraries).Count, @($lib.duplicates).Count)
  if ($a.candidates) {
    Write-Host ("CANDIDATE RULES: {0} found and listed only (nothing approved or run); {1} blocker(s), {2} warning(s)" -f @($a.candidates.candidates).Count, $a.candidates.blockers, $a.candidates.warnings)
    foreach ($c in @($a.candidates.candidates | Where-Object { $_.severity -eq "blocker" })) { Write-Host ("  BLOCKER in {0}: {1}" -f (($c.file -split '/')[-1]), $c.issues[0]) -ForegroundColor Red }
  }
  Write-Host ("LINKS: {0} in total, none followed: {1} resolve inside the upload, {2} proposed by name (you confirm), {3} with several candidates, {4} with no match; {5} go to the pathway list, {6} are web references" -f $a.links.total, $c.resolved, $c.proposed, $c.ambiguous, $c.unresolved, $c.navigation, $c.reference)
}
ShowList "PROBLEMS TO FIX" $j.refusals
ShowList "IGNORED" $j.ignored
ShowList "NOTES" $j.notes
if ($j.accepted) {
  Write-Host ""; Write-Host ("FILES THAT WOULD BE IMPORTED ({0})" -f @($j.files).Count)
  foreach ($f in (@($j.files) | Select-Object -First 60)) { Write-Host ("  {0}  ({1} KB)" -f $f.safe, [math]::Round($f.size / 1024)) }
}
Write-Host ""; Write-Host "Nothing was stored or changed."
