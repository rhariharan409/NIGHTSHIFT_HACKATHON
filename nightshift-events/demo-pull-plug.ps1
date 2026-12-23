# Narrated pull-the-plug demo for a screen recording.
#   .\demo-pull-plug.ps1                        use the session that is running now (e.g. the 6-hour run)
#   .\demo-pull-plug.ps1 -NewSession -Minutes 10 start a short session first (only if nothing is running)
#   add -NoPause to run straight through without "press Enter"
# Each step prints what it is about to show, runs the real command, and waits
# for Enter so you can talk over it.
param([switch]$NewSession, [int]$Minutes = 10, [switch]$NoPause)
$ns = $PSScriptRoot
. (Join-Path $ns "lib\nightshift.ps1")
Set-Location $ns
$host.UI.RawUI.WindowTitle = "Night Shift - pull-the-plug demo"
$script:step = 0

function Show-Step([string]$title, [string]$what) {
  $script:step++
  Write-Host ""
  Write-Host ("=" * 78) -ForegroundColor DarkCyan
  Write-Host (" STEP {0}: {1}" -f $script:step, $title) -ForegroundColor Cyan
  Write-Host ("=" * 78) -ForegroundColor DarkCyan
  if ($what) { Write-Host $what -ForegroundColor Gray }
  Write-Host ""
}
function Wait-Enter([string]$msg = "Press Enter for the next step") { if (-not $NoPause) { Write-Host ""; Read-Host $msg | Out-Null } }
function Show-Cmd([string]$cmd) { Write-Host "PS> $cmd" -ForegroundColor Yellow }
function Get-Ours { @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'desk\.mjs|shift\\run\.ts|collect-audit\.mjs|supervisor\.mjs' }) }
function Show-Ours {
  # Name each live process from the session's pid files.
  $session = Join-Path $ns ("audit-logs\" + (Get-Content (Join-Path $ns "audit-logs\CURRENT")).Trim())
  $names = @{}
  if (Test-Path (Join-Path $session "pids.json")) { (Get-Content (Join-Path $session "pids.json") -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $names[[int]$_.Value] = $_.Name } }
  foreach ($f in "collector", "supervisor") { $pf = Join-Path $session "$f.pid"; if (Test-Path $pf) { $names[[int](Get-Content $pf).Trim()] = $(if ($f -eq "collector") { "audit collector" } else { "supervisor" }) } }
  $p = Get-Ours
  if (-not $p.Count) { Write-Host "  (no night-shift processes running)" -ForegroundColor Red; return }
  foreach ($x in $p) {
    $n = $names[[int]$x.ProcessId]
    if (-not $n) { if ($x.CommandLine -match 'loader\.mjs') { continue }; $n = "child process" }
    Write-Host ("  PID {0,-7} {1}" -f $x.ProcessId, $n) -ForegroundColor Green
  }
}
function Get-Session { (Get-Content (Join-Path $ns "audit-logs\CURRENT")).Trim() }
function Show-Doing {
  # What each desk is doing right now, from its own saved progress.
  $stamp = Get-Session
  $meta = Get-Content (Join-Path $ns "audit-logs\$stamp\session.json") -Raw | ConvertFrom-Json
  foreach ($d in "issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk") {
    $run = Get-ChildItem (Join-Path (Get-DeskDir $d) "runs") -Directory -Filter "*-$($meta.tag)" | Sort-Object Name | Select-Object -Last 1
    if (-not $run -or -not (Test-Path (Join-Path $run.FullName "state.json"))) { Write-Host ("  {0,-28} not started" -f $d); continue }
    $s = Get-Content (Join-Path $run.FullName "state.json") -Raw | ConvertFrom-Json
    $done = @($s.loop.done) -join ", "
    Write-Host ("  {0,-28} working on: {1,-8} finished: {2}" -f $d, $(if ($s.loop.current) { $s.loop.current } else { "-" }), $(if ($done) { $done } else { "none yet" }))
  }
  $six = Get-ChildItem (Join-Path (Get-SixRoot) "runs") -Directory -Filter "*-$($meta.tag)-*" | Select-Object -Last 1
  if ($six -and (Test-Path (Join-Path $six.FullName "events.log"))) {
    $last = Get-Content (Join-Path $six.FullName "events.log") -Tail 1
    Write-Host ("  {0,-28} last step:  {1}" -f "six-events", ($last -replace '^\S+ \S+ ', ''))
  }
}

# ---------------------------------------------------------------- intro
Clear-Host
Write-Host ""
Write-Host "  NIGHT SHIFT - PULL-THE-PLUG TEST" -ForegroundColor White
Write-Host "  9 events: 3 Omega+Tirion desks (issue triage, incident watcher, docs drift)" -ForegroundColor Gray
Write-Host "  + 6 sources (alerts, drift, PRs, tech debt, dependencies, flaky tests)." -ForegroundColor Gray
Write-Host "  We kill everything at once, with no warning, then resume: each desk must carry" -ForegroundColor Gray
Write-Host "  on from where it was, not from the beginning, with its audit log intact." -ForegroundColor Gray
Wait-Enter "Press Enter to begin"

# ---------------------------------------------------------------- 1. session
if ($NewSession) {
  if ((Get-Ours).Count) { Write-Host "A session is already running. Run without -NewSession to demo on it, or stop it first." -ForegroundColor Red; exit 1 }
  Show-Step "Start a $Minutes-minute session" "All 9 events start, with the audit collector and the supervisor."
  Show-Cmd ".\start-nightshift.ps1 -Minutes $Minutes"
  & (Join-Path $ns "start-nightshift.ps1") -Minutes $Minutes -NoWatch
  Write-Host "`nLetting the desks get into their work (90 s)..." -ForegroundColor Gray
  for ($i = 90; $i -gt 0; $i -= 10) { Write-Host -NoNewline "$i.. "; Start-Sleep 10 }
  Write-Host ""
  Wait-Enter
}
Show-Step "The session is running" "Session $(Get-Session). These are the live processes:"
Show-Cmd ".\nightshift-status.ps1"
& (Join-Path $ns "nightshift-status.ps1") | Select-Object -First 6
Write-Host ""
Show-Ours
Wait-Enter

# ---------------------------------------------------------------- 2. before
Show-Step "What each desk is doing right now" "Remember these: after the restart they must carry on from here."
Show-Doing
Wait-Enter

# ---------------------------------------------------------------- 3. pull
Show-Step "PULL THE PLUG" "taskkill /F /T on the supervisor, the collector and every desk, with their Omega and Tirion children. No warning, no clean shutdown: like a power cut."
Show-Cmd ".\pull-plug.ps1"
& (Join-Path $ns "pull-plug.ps1")
Start-Sleep 2
Write-Host "`nNight-shift processes left running:" -ForegroundColor Gray
Show-Ours
Wait-Enter

# ---------------------------------------------------------------- 4. after the cut
Show-Step "The audit logs stop mid-work" "The last record of each log: no 'desk.stopped', because nothing got to shut down."
$stamp = Get-Session
$meta = Get-Content (Join-Path $ns "audit-logs\$stamp\session.json") -Raw | ConvertFrom-Json
foreach ($d in "issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk", "six-events") {
  $run = Get-ChildItem (Join-Path (Get-DeskDir $d) "runs") -Directory -Filter (Get-DeskRunFilter $d $meta.tag) | Sort-Object Name | Select-Object -Last 1
  $last = Get-Content (Join-Path $run.FullName "audit.jsonl") -Tail 1 | ConvertFrom-Json
  Write-Host ("  {0,-28} record {1,-5} {2,-22} {3}" -f $d, $last.seq, $last.event, $(if ($last.ref) { "[$($last.ref)]" } else { "" }))
}
Wait-Enter

# ---------------------------------------------------------------- 5. resume
Show-Step "Resume" "Same session, same audit logs, same end time. Finished items are skipped; the item that was cut off is cleaned up and redone."
Show-Cmd ".\resume-nightshift.ps1"
& (Join-Path $ns "resume-nightshift.ps1") -NoWatch
Write-Host "`nGiving the desks a moment to reload their checkpoints (25 s)..." -ForegroundColor Gray
Start-Sleep 25
Wait-Enter

# ---------------------------------------------------------------- 6. proof
Show-Step "Proof: they carried on where they left off" "Each desk recorded desk.resumed with what it was doing; every hash chain still verifies."
Show-Cmd "node verify-session.mjs"
node (Join-Path $ns "verify-session.mjs")
Write-Host ""
Show-Doing
Wait-Enter

# ---------------------------------------------------------------- 7. UI
Show-Step "The live UI" "All 9 events, the live audit timeline, and the download for the full verified audit package."
Show-Cmd ".\start-ui.ps1"
& (Join-Path $ns "start-ui.ps1")
Write-Host ""
Write-Host "Audit logs are stored in: $ns\audit-logs\$stamp" -ForegroundColor Green
Write-Host "Download them as one verified zip from the UI (Night Session -> Download full audit package)," -ForegroundColor Green
Write-Host "or run:  node export-audit.mjs audit-logs\$stamp" -ForegroundColor Green
Write-Host "`nDemo finished." -ForegroundColor Cyan
