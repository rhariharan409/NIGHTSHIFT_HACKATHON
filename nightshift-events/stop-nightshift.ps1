# Stop the current session's desks early. Each desk is asked first (so its audit
# log ends with desk.stopped) and only force-stopped if it does not exit.
$ns = $PSScriptRoot
$session = Join-Path $ns ("audit-logs\" + (Get-Content (Join-Path $ns "audit-logs\CURRENT")).Trim())
# Tell the supervisor first, so it does not restart desks we are stopping.
New-Item -ItemType File -Force (Join-Path $session "STOPPING") | Out-Null
$svFile = Join-Path $session "supervisor.pid"
if (Test-Path $svFile) {
  $svId = [int](Get-Content $svFile).Trim()
  $svp = Get-CimInstance Win32_Process -Filter "ProcessId = $svId" -ErrorAction SilentlyContinue
  if ($svp -and $svp.CommandLine -match "supervisor\.mjs") { taskkill /PID $svId /T /F | Out-Null; Write-Host "supervisor: stopped" }
}
$pids = Get-Content (Join-Path $session "pids.json") -Raw | ConvertFrom-Json
foreach ($p in $pids.PSObject.Properties) { New-Item -ItemType File -Force (Join-Path $ns "$($p.Name)\runs\STOP") | Out-Null }
Write-Host "Asked all desks to stop; waiting up to 60 s..."
$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline -and ($pids.PSObject.Properties | Where-Object { Get-Process -Id $_.Value -ErrorAction SilentlyContinue })) { Start-Sleep 3 }
foreach ($p in $pids.PSObject.Properties) {
  if (Get-Process -Id $p.Value -ErrorAction SilentlyContinue) { taskkill /PID $p.Value /T /F | Out-Null; Write-Host "$($p.Name): force-stopped (was mid-task)" }
  else { Write-Host "$($p.Name): stopped" }
  Remove-Item (Join-Path $ns "$($p.Name)\runs\STOP") -ErrorAction SilentlyContinue
}
