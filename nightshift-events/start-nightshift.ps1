# Start all three night-shift desks in the background, a collector that gathers
# their audit logs into audit-logs\<session>, and a live audit terminal.
#   .\start-nightshift.ps1                 # 5-minute session (whole feed squeezed in)
#   .\start-nightshift.ps1 -Minutes 360    # full 6-hour night, real feed timing
param([ValidateRange(1, 10080)][int]$Minutes = 5, [switch]$NoViewer)

$ns = $PSScriptRoot
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$tag = "s$($stamp -replace '-', '')"
$session = Join-Path $ns "audit-logs\$stamp"
New-Item -ItemType Directory -Force $session | Out-Null

$short = $Minutes -le 30
$deskArgs = @("desk.mjs", "--minutes", $Minutes, "--kind", $tag)
if ($short) { $deskArgs += @("--fit-feed", "--heartbeat", "1", "--poll", "10") }

$pids = [ordered]@{}
foreach ($d in "issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer") {
  $p = Start-Process -FilePath "node" -ArgumentList $deskArgs -WorkingDirectory (Join-Path $ns $d) -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $session "$d.console.log") -RedirectStandardError (Join-Path $session "$d.console.err.log") -PassThru
  $pids[$d] = $p.Id
  Write-Host ("started {0,-28} PID {1}" -f $d, $p.Id)
}
$pidsFile = Join-Path $session "pids.json"
($pids | ConvertTo-Json) | Set-Content -Path $pidsFile -Encoding ascii
Set-Content -Path (Join-Path $ns "audit-logs\CURRENT") -Value $stamp -Encoding ascii

$c = Start-Process -FilePath "node" -ArgumentList @('collect-audit.mjs', ('"' + $session + '"'), $tag, ('"' + $pidsFile + '"')) -WorkingDirectory $ns -WindowStyle Hidden -PassThru
Write-Host ("started {0,-28} PID {1}" -f "audit collector", $c.Id)

if (-not $NoViewer) {
  Start-Process powershell -ArgumentList '-NoExit', '-File', ('"' + (Join-Path $ns "watch-audit.ps1") + '"'), ('"' + $session + '"')
}
Write-Host "Session $stamp running for $Minutes min. Status: .\nightshift-status.ps1"
