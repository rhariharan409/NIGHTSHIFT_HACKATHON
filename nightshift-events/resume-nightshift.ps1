# Carry an interrupted night-shift session on from where it stopped: after a
# crash, a closed terminal, a reboot or a pulled plug.
#   .\resume-nightshift.ps1                  # resume the session in audit-logs\CURRENT
#   .\resume-nightshift.ps1 -Stamp 20261223-010203
# Each desk reopens its own run folder, continues its hash-chained audit log
# (desk.resumed is recorded), skips what it already finished, cleans up and
# redoes only the item that was cut off, and keeps the original end time.
# Desks that already finished are left alone.
param([string]$Stamp, [switch]$NoWatch)

$ns = $PSScriptRoot
. (Join-Path $ns "lib\nightshift.ps1")
if (-not $Stamp) { $Stamp = (Get-Content (Join-Path $ns "audit-logs\CURRENT")).Trim() }
$session = Join-Path $ns "audit-logs\$Stamp"
if (-not (Test-Path $session)) { Write-Host "No session folder $session" -ForegroundColor Red; exit 1 }
$sessionFile = Join-Path $session "session.json"
if (Test-Path $sessionFile) { $meta = Get-Content $sessionFile -Raw | ConvertFrom-Json; $tag = $meta.tag; $Minutes = [int]$meta.minutes }
else { $tag = "s$($Stamp -replace '-', '')"; $Minutes = 360; Write-Host "session.json missing: assuming tag $tag, $Minutes min" -ForegroundColor Yellow }
$desks = $Desks
$interval = if ($meta -and $meta.interval) { [int]$meta.interval } elseif ($Minutes -le 30) { 120 } else { 300 }

# 1. Make sure nothing from the old processes is still running. PIDs can be
#    reused after a reboot, so only a node process running our script counts.
$oldPids = if (Test-Path (Join-Path $session "pids.json")) { Get-Content (Join-Path $session "pids.json") -Raw | ConvertFrom-Json } else { $null }
if ($oldPids) { foreach ($p in $oldPids.PSObject.Properties) { if (Stop-OurNode $p.Value (Get-DeskScript $p.Name)) { Write-Host "$($p.Name): old process $($p.Value) was still running, stopped it" } } }
$svPidFile = Join-Path $session "supervisor.pid"
if (Test-Path $svPidFile) { if (Stop-OurNode ([int](Get-Content $svPidFile).Trim()) "supervisor.mjs") { Write-Host "old supervisor stopped" } }
$colPidFile = Join-Path $session "collector.pid"
if (Test-Path $colPidFile) { if (Stop-OurNode ([int](Get-Content $colPidFile).Trim()) "collect-audit.mjs") { Write-Host "old audit collector stopped" } }

# 2. Start every desk whose run has not finished (no result.json yet).
$n = (Get-ChildItem $session -Filter "*.resume-*.console.log" -ErrorAction SilentlyContinue | Measure-Object).Count + 1
# Desks get --resume; six-events resumes from its SQLite checkpoint when given the same command.
Set-TirionEnv
$pids = [ordered]@{}
foreach ($d in $desks) {
  $run = Get-ChildItem (Join-Path (Get-DeskDir $d) "runs") -Directory -Filter (Get-DeskRunFilter $d $tag) -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
  if ($run -and (Test-Path (Join-Path $run.FullName "result.json"))) { Write-Host ("{0,-28} already finished, left alone" -f $d) -ForegroundColor Gray; continue }
  Remove-Item (Join-Path (Get-DeskDir $d) "runs\STOP") -ErrorAction SilentlyContinue
  $p = Start-Process -FilePath "node" -ArgumentList (Get-DeskArgs $d $tag $Minutes $interval -Resume) -WorkingDirectory (Get-DeskDir $d) -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $session "$d.resume-$n.console.log") -RedirectStandardError (Join-Path $session "$d.resume-$n.console.err.log") -PassThru
  $pids[$d] = $p.Id
  Write-Host ("resumed {0,-28} PID {1}{2}" -f $d, $p.Id, $(if ($run) { "  (run $($run.Name))" } else { "  (no run yet: starting fresh)" })) -ForegroundColor Green
}
if (-not $pids.Count) { Write-Host "Every desk in session $Stamp has finished; nothing to resume." -ForegroundColor Cyan; exit 0 }

$pidsFile = Join-Path $session "pids.json"
($pids | ConvertTo-Json) | Set-Content -Path $pidsFile -Encoding ascii
Set-Content -Path (Join-Path $ns "audit-logs\CURRENT") -Value $Stamp -Encoding ascii
$c = Start-Process -FilePath "node" -ArgumentList @("collect-audit.mjs", (Quote-Arg $session), $tag, (Quote-Arg $pidsFile)) -WorkingDirectory $ns -WindowStyle Hidden -PassThru
Set-Content -Path $colPidFile -Value $c.Id -Encoding ascii
Write-Host ("resumed {0,-28} PID {1}" -f "audit collector", $c.Id) -ForegroundColor Green

# Supervisor: restarts anything that dies on its own, switches Gemini keys when
# quota runs out, keeps Windows awake, packages the audit log at the end.
Write-Host ("{0} {1,-28} PID {2}" -f "resumed", "supervisor", (Start-Supervisor $session))
if (-not $NoWatch) { Start-Process powershell -ArgumentList '-NoExit', '-File', (Quote-Arg (Join-Path $ns "watch-audit.ps1")), (Quote-Arg $session) }
Write-Host "`nSession $Stamp resumed. Each desk keeps its original end time. Status: .\nightshift-status.ps1"
