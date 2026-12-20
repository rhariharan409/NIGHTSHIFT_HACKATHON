# Stop the desk started by start-desk.ps1 (only that process and its children).
# Asks politely first so the audit log records the stop; forces it after a wait.
param([int]$WaitSeconds = 150)
$runs = Join-Path $PSScriptRoot "runs"
$pidFile = Join-Path $runs "desk.pid"
if (-not (Test-Path $pidFile)) { Write-Host "No desk.pid: nothing to stop."; exit 0 }
$deskPid = [int](Get-Content $pidFile)
if (-not (Get-Process -Id $deskPid -ErrorAction SilentlyContinue)) { Write-Host "Desk PID $deskPid is not running."; exit 0 }

New-Item -ItemType File -Force (Join-Path $runs "STOP") | Out-Null
Write-Host "Asked the desk to stop; waiting up to $WaitSeconds s for it to log the stop..."
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ((Get-Date) -lt $deadline -and (Get-Process -Id $deskPid -ErrorAction SilentlyContinue)) { Start-Sleep -Seconds 5 }
if (Get-Process -Id $deskPid -ErrorAction SilentlyContinue) {
  taskkill /PID $deskPid /T /F | Out-Null
  Remove-Item (Join-Path $runs "STOP") -ErrorAction SilentlyContinue
  Write-Host "Desk was busy (likely mid-fix); force-stopped PID $deskPid. Records written before the stop are kept."
} else { Write-Host "Desk stopped cleanly; the audit log ends with desk.stopped." }
