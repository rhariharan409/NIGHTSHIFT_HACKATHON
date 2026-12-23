# Pull-the-plug test: kill the current session's desks, their Omega/Tirion
# child processes and the audit collector at once, with no warning and no
# clean shutdown (taskkill /F /T), as a power cut would. Then run
# .\resume-nightshift.ps1 and check that each desk carries on where it was.
$ns = $PSScriptRoot
$stamp = (Get-Content (Join-Path $ns "audit-logs\CURRENT")).Trim()
$session = Join-Path $ns "audit-logs\$stamp"
$pids = Get-Content (Join-Path $session "pids.json") -Raw | ConvertFrom-Json
$targets = @()
# Supervisor first (or it would restart the desks), then the collector
# (or it would see the desks die and close the session itself), then the desks.
$sv = Join-Path $session "supervisor.pid"
if (Test-Path $sv) { $targets += [pscustomobject]@{ Name = "supervisor"; Id = [int](Get-Content $sv).Trim(); Script = "supervisor.mjs" } }
$col = Join-Path $session "collector.pid"
if (Test-Path $col) { $targets += [pscustomobject]@{ Name = "audit collector"; Id = [int](Get-Content $col).Trim(); Script = "collect-audit.mjs" } }
foreach ($p in $pids.PSObject.Properties) { $targets += [pscustomobject]@{ Name = $p.Name; Id = [int]$p.Value; Script = $(if ($p.Name -eq "six-events") { "run.ts" } else { "desk.mjs" }) } }
foreach ($t in $targets) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($t.Id)" -ErrorAction SilentlyContinue
  if ($proc -and $proc.Name -eq "node.exe" -and $proc.CommandLine -match [regex]::Escape($t.Script)) {
    taskkill /PID $t.Id /T /F | Out-Null
    Write-Host ("PLUG PULLED  {0,-28} PID {1}" -f $t.Name, $t.Id) -ForegroundColor Red
  } else { Write-Host ("not running  {0,-28} PID {1}" -f $t.Name, $t.Id) -ForegroundColor Gray }
}
Add-Content -Path (Join-Path $session "pull-plug.log") -Value "$((Get-Date).ToString('o')) plug pulled on $($targets.Count) processes"
Write-Host "`nSession $stamp killed hard. Resume it with .\resume-nightshift.ps1"
