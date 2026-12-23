# Start the three night-shift desks and the six-event shift in the background, a collector that gathers
# their audit logs into audit-logs\<session>, and a live audit terminal.
#   .\start-nightshift.ps1                 # 5-minute session (whole feed squeezed in)
#   .\start-nightshift.ps1 -Minutes 360    # full 6-hour night, real feed timing
# Interrupted (crash, closed laptop, power cut)? .\resume-nightshift.ps1 carries
# the same session on from where each desk stopped.
param([ValidateRange(1, 10080)][int]$Minutes = 5, [Alias("NoWatch")][switch]$NoViewer)

$ns = $PSScriptRoot
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$tag = "s$($stamp -replace '-', '')"
$session = Join-Path $ns "audit-logs\$stamp"
New-Item -ItemType Directory -Force $session | Out-Null

. (Join-Path $ns "lib\nightshift.ps1")
Set-TirionEnv
$interval = if ($Minutes -le 30) { 120 } else { 300 }
# Three Omega + Tirion desks, and six-events: the six-source shift (alerts,
# drift, PRs, tech debt, deps, flaky tests) that checkpoints to SQLite.
$pids = [ordered]@{}
foreach ($d in $Desks) {
  $p = Start-Process -FilePath "node" -ArgumentList (Get-DeskArgs $d $tag $Minutes $interval) -WorkingDirectory (Get-DeskDir $d) -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $session "$d.console.log") -RedirectStandardError (Join-Path $session "$d.console.err.log") -PassThru
  $pids[$d] = $p.Id
  Write-Host ("started {0,-28} PID {1}" -f $d, $p.Id)
}
@{ stamp = $stamp; tag = $tag; minutes = $Minutes; interval = $interval; startedAt = (Get-Date).ToString("o") } | ConvertTo-Json | Set-Content -Path (Join-Path $session "session.json") -Encoding ascii
$pidsFile = Join-Path $session "pids.json"
($pids | ConvertTo-Json) | Set-Content -Path $pidsFile -Encoding ascii
Set-Content -Path (Join-Path $ns "audit-logs\CURRENT") -Value $stamp -Encoding ascii

$c = Start-Process -FilePath "node" -ArgumentList @('collect-audit.mjs', ('"' + $session + '"'), $tag, ('"' + $pidsFile + '"')) -WorkingDirectory $ns -WindowStyle Hidden -PassThru
Write-Host ("started {0,-28} PID {1}" -f "audit collector", $c.Id)
Set-Content -Path (Join-Path $session "collector.pid") -Value $c.Id -Encoding ascii

# Supervisor: restarts anything that dies on its own, switches Gemini keys when
# quota runs out, keeps Windows awake, packages the audit log at the end.
Write-Host ("started {0,-28} PID {1}" -f "supervisor", (Start-Supervisor $session))

if (-not $NoViewer) {
  Start-Process powershell -ArgumentList '-NoExit', '-File', ('"' + (Join-Path $ns "watch-audit.ps1") + '"'), ('"' + $session + '"')
}
Write-Host "`nSession $stamp running for $Minutes min. Audit logs: $session"
Write-Host "Status: .\nightshift-status.ps1   Stop early: .\stop-nightshift.ps1   After an interruption: .\resume-nightshift.ps1"
