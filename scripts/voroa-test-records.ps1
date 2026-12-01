<#
Care Pathway: try the synthetic clinical record routes of the TEST environment.
Run:  powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-records.ps1
It asks for the service address and the test-login secret (read hidden). Synthetic data only.
The service needs TEST_LOGIN_SECRET and TEST_CLINICAL_SCOPE=true set in Voroa, and the database setup script run.
#>
$ErrorActionPreference = "Stop"
$base = (Read-Host "Service address, e.g. https://care-pathway.onvoroa.com").Trim().TrimEnd('/')
$sec = Read-Host "Test-login secret (hidden)" -AsSecureString
$secret = [System.Net.NetworkCredential]::new("", $sec).Password

$tenantA = "a0000000-0000-4000-8000-000000000001"
$tenantB = "b0000000-0000-4000-8000-000000000001"
$clinician = "a0000000-0000-4000-8000-0000000000a6"
$nurse = "a0000000-0000-4000-8000-0000000000a7"
$adminB = "b0000000-0000-4000-8000-0000000000b1"

function Call($method, $path, $token, $body, $withSecret) {
  $headers = @{}
  if ($token) { $headers["Authorization"] = "Bearer $token" }
  if ($withSecret) { $headers["X-Test-Login-Secret"] = $secret }
  $req = @{ Uri = "$base$path"; Method = $method; Headers = $headers; UseBasicParsing = $true }
  if ($body) { $req["Body"] = ($body | ConvertTo-Json -Compress); $req["ContentType"] = "application/json" }
  try {
    $r = Invoke-WebRequest @req
    return [pscustomobject]@{ Status = [int]$r.StatusCode; Json = ($r.Content | ConvertFrom-Json) }
  } catch {
    $code = 0; $json = $null
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) { try { $json = $_.ErrorDetails.Message | ConvertFrom-Json } catch { } }
    return [pscustomobject]@{ Status = $code; Json = $json }
  }
}
function Check($name, $ok, $detail) {
  if ($ok) { Write-Host ("PASS  " + $name) -ForegroundColor Green } else { Write-Host ("FAIL  " + $name + "  " + $detail) -ForegroundColor Red; $script:failed = $true }
}
$failed = $false

Write-Host ""; Write-Host "Waking the service (the first request after a quiet period can take a few seconds)..."
for ($i = 0; $i -lt 12; $i++) { $h = Call "GET" "/healthz" $null $null $false; if ($h.Status -eq 200) { break }; Start-Sleep -Seconds 5 }
Check "service answers" ($h.Status -eq 200) "status $($h.Status)"

$c = Call "POST" "/v0/test/login" $null @{ tenantId = $tenantA; userId = $clinician } $true
if ($c.Status -eq 404) { Write-Host "The test login is not enabled on this service (no TEST_LOGIN_SECRET). Stopping." -ForegroundColor Yellow; return }
Check "synthetic clinician signs in (test login)" ($c.Status -eq 200) "status $($c.Status)"
$n = Call "POST" "/v0/test/login" $null @{ tenantId = $tenantA; userId = $nurse } $true
Check "synthetic nurse signs in (test login)" ($n.Status -eq 200) "status $($n.Status)"
if ($c.Status -ne 200 -or $n.Status -ne 200) { Write-Host "Cannot continue: run the database setup script so the synthetic users exist." -ForegroundColor Yellow; return }
$tc = $c.Json.accessToken; $tn = $n.Json.accessToken

$probe = Call "GET" "/v0/patients" $tc $null $false
if ($probe.Status -eq 403 -and ($probe.Json.reasons -join " ") -match "scope-of-practice") { Write-Host "Clinical access is denied because TEST_CLINICAL_SCOPE is not set to true on the service. That is the safe default. Stopping." -ForegroundColor Yellow; return }
if ($probe.Status -eq 404) { Write-Host "This service does not have the clinical record routes (older code). Stopping." -ForegroundColor Yellow; return }

Check "a label that is not synthetic is refused" ((Call "POST" "/v0/patients" $tc @{ label = "Real Person" } $false).Status -eq 400) ""
Check "a nurse cannot register a patient" ((Call "POST" "/v0/patients" $tn @{ label = "Synthetic Patient N" } $false).Status -eq 403) ""
$p = Call "POST" "/v0/patients" $tc @{ label = "Synthetic Patient (tester)" } $false
Check "a clinician registers a synthetic patient" ($p.Status -eq 201) "status $($p.Status)"
$pid2 = $p.Json.patientId
Check "the clinician sees the patient in their list" (@((Call "GET" "/v0/patients" $tc $null $false).Json.patients | Where-Object { $_.patientId -eq $pid2 }).Count -ge 1) ""
Check "the nurse does not (no care relationship)" (@((Call "GET" "/v0/patients" $tn $null $false).Json.patients | Where-Object { $_.patientId -eq $pid2 }).Count -eq 0) ""
Check "the nurse cannot open the patient's history" ((Call "GET" "/v0/patients/$pid2/history" $tn $null $false).Status -eq 403) ""
Check "a patient that does not exist looks the same to the nurse" ((Call "GET" "/v0/patients/a0000000-0000-4000-8000-0000000000ee/history" $tn $null $false).Status -eq 403) ""
$other = Call "POST" "/v0/test/login" $null @{ tenantId = $tenantB; userId = $adminB } $true
Check "another tenant cannot open the patient" ((Call "GET" "/v0/patients/$pid2/history" $other.Json.accessToken $null $false).Status -eq 403) ""

$e = Call "POST" "/v0/patients/$pid2/encounters" $tc @{ reason = "Synthetic visit" } $false
Check "an encounter is opened" ($e.Status -eq 201) "status $($e.Status)"
Check "a second open encounter is refused" ((Call "POST" "/v0/patients/$pid2/encounters" $tc @{ reason = "again" } $false).Status -eq 409) ""
$note = Call "POST" "/v0/patients/$pid2/encounters/$($e.Json.encounterId)/notes" $tc @{ text = "first synthetic note" } $false
Check "a note is added" ($note.Status -eq 201) "status $($note.Status)"
Check "an unknown field in a note is refused" ((Call "POST" "/v0/patients/$pid2/encounters/$($e.Json.encounterId)/notes" $tc @{ text = "x"; extra = 1 } $false).Status -eq 400) ""
Check "a correction is added (the original stays)" ((Call "POST" "/v0/patients/$pid2/corrections" $tc @{ correctsEventId = $note.Json.eventId; text = "corrected synthetic note" } $false).Status -eq 201) ""
Check "the encounter is closed" ((Call "POST" "/v0/patients/$pid2/encounters/$($e.Json.encounterId)/close" $tc @{} $false).Status -eq 201) ""
Check "a note after closing is refused" ((Call "POST" "/v0/patients/$pid2/encounters/$($e.Json.encounterId)/notes" $tc @{ text = "late" } $false).Status -eq 409) ""

$hist = Call "GET" "/v0/patients/$pid2/history" $tc $null $false
Check "the history reads back with an intact chain" ($hist.Status -eq 200 -and $hist.Json.chainOk -eq $true) "status $($hist.Status)"
Check "it has the five expected events" (@($hist.Json.events).Count -eq 5) "count $(@($hist.Json.events).Count)"
Check "the original note and its correction are both there" ($hist.Json.encounters[0].notes[0].text -eq "first synthetic note" -and @($hist.Json.encounters[0].notes[0].corrections).Count -eq 1) ""

$secret = $null
Write-Host ""
if ($failed) { Write-Host "SOME CHECKS FAILED (see the lines above)." -ForegroundColor Red } else { Write-Host "ALL CHECKS PASSED." -ForegroundColor Green }
