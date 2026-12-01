<#
Care Pathway: try the protected API of the TEST environment with synthetic users.
Run:  powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-api.ps1
It asks for the service address (for example https://care-pathway.onvoroa.com) and for the test-login secret
(the TEST_LOGIN_SECRET you set in Voroa). The secret is read hidden. Nothing here touches real data.
#>
$ErrorActionPreference = "Stop"
$base = (Read-Host "Service address, e.g. https://care-pathway.onvoroa.com").Trim().TrimEnd('/')
$sec = Read-Host "Test-login secret (hidden)" -AsSecureString
$secret = [System.Net.NetworkCredential]::new("", $sec).Password

$tenantA = "a0000000-0000-4000-8000-000000000001"
$tenantB = "b0000000-0000-4000-8000-000000000001"
$admin  = "a0000000-0000-4000-8000-0000000000a1"
$author = "a0000000-0000-4000-8000-0000000000a2"
$adminB = "b0000000-0000-4000-8000-0000000000b1"

function Call($method, $path, $token, $body, $withSecret) {
  $headers = @{}
  if ($token) { $headers["Authorization"] = "Bearer $token" }
  if ($withSecret) { $headers["X-Test-Login-Secret"] = $secret }
  $args = @{ Uri = "$base$path"; Method = $method; Headers = $headers; UseBasicParsing = $true }
  if ($body) { $args["Body"] = ($body | ConvertTo-Json -Compress); $args["ContentType"] = "application/json" }
  try {
    $r = Invoke-WebRequest @args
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

$bad = Call "POST" "/v0/test/login" $null @{ tenantId = $tenantA; userId = $admin } $false
Check "login without the secret is refused" ($bad.Status -eq 401 -or $bad.Status -eq 404) "status $($bad.Status)"
if ($bad.Status -eq 404) { Write-Host "The test login is not enabled on this service (no TEST_LOGIN_SECRET set). Stopping." -ForegroundColor Yellow; return }

$a = Call "POST" "/v0/test/login" $null @{ tenantId = $tenantA; userId = $admin } $true
Check "synthetic administrator can sign in (test login)" ($a.Status -eq 200) "status $($a.Status)"
$u = Call "POST" "/v0/test/login" $null @{ tenantId = $tenantA; userId = $author } $true
Check "synthetic author can sign in (test login)" ($u.Status -eq 200) "status $($u.Status)"
if ($a.Status -ne 200 -or $u.Status -ne 200) { Write-Host "Cannot continue: run the database setup script so the synthetic users exist." -ForegroundColor Yellow; return }
$tokA = $a.Json.accessToken; $tokU = $u.Json.accessToken

$me = Call "GET" "/v0/me" $tokU $null $false
Check "author sees own identity and role" ($me.Status -eq 200 -and $me.Json.roles -contains "author") "status $($me.Status)"
Check "no token is refused" ((Call "GET" "/v0/me" $null $null $false).Status -eq 401) ""
Check "author cannot read the audit log" ((Call "GET" "/v0/audit" $tokU $null $false).Status -eq 403) ""
$au = Call "GET" "/v0/audit?limit=50" $tokA $null $false
Check "administrator can read the audit log, and the chain is intact" ($au.Status -eq 200 -and $au.Json.chainOk -eq $true) "status $($au.Status)"
# @(...) matters: Windows PowerShell 5.1 gives no Count for a single matching object, so wrap the matches in an array first.
Check "the author's refusal was recorded" (@($au.Json.events | Where-Object { $_.action -eq "policy.denied" -and $_.actorId -eq $author }).Count -ge 1) ""

$g1 = Call "POST" "/v0/admin/roles" $tokA @{ userId = $author; role = "specialty_reviewer" } $false
Check "granting a role needs a fresh step-up (refused first)" ($g1.Status -eq 403) "status $($g1.Status)"
Check "test step-up" ((Call "POST" "/v0/test/step-up" $tokA $null $false).Status -eq 200) ""
$g2 = Call "POST" "/v0/admin/roles" $tokA @{ userId = $author; role = "specialty_reviewer" } $false
Check "granting a role works after the step-up" ($g2.Status -eq 200) "status $($g2.Status)"
Check "nobody can grant a role to themselves" ((Call "POST" "/v0/admin/roles" $tokA @{ userId = $admin; role = "author" } $false).Status -eq 403) ""
Check "another tenant's user cannot be given a role" ((Call "POST" "/v0/admin/roles" $tokA @{ userId = $adminB; role = "author" } $false).Status -eq 404) ""
$me2 = Call "GET" "/v0/me" $tokU $null $false
Check "the author now has the new role" ($me2.Json.roles -contains "specialty_reviewer") ""

$forged = "$tenantB." + $tokA.Split('.')[1]
Check "a token with another tenant's prefix is refused" ((Call "GET" "/v0/me" $forged $null $false).Status -eq 401) ""

$secret = $null
Write-Host ""
if ($failed) { Write-Host "SOME CHECKS FAILED (see the lines above)." -ForegroundColor Red } else { Write-Host "ALL CHECKS PASSED." -ForegroundColor Green }
