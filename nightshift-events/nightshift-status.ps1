# Is the current session running? Which desks, how many audit records so far?
$ns = $PSScriptRoot
$stamp = (Get-Content (Join-Path $ns "audit-logs\CURRENT")).Trim()
$session = Join-Path $ns "audit-logs\$stamp"
$pids = Get-Content (Join-Path $session "pids.json") -Raw | ConvertFrom-Json
Write-Host "Session $stamp  ($session)" -ForegroundColor Cyan
foreach ($p in $pids.PSObject.Properties) {
  $running = [bool](Get-Process -Id $p.Value -ErrorAction SilentlyContinue)
  $audit = Join-Path $session "$($p.Name)\audit.jsonl"
  $n = if (Test-Path $audit) { (Get-Content $audit).Count } else { 0 }
  $last = if ($n) { (Get-Content $audit -Tail 1 | ConvertFrom-Json).event } else { "-" }
  Write-Host ("{0,-28} {1,-8} {2,4} audit records, last: {3}" -f $p.Name, $(if ($running) { "RUNNING" } else { "done" }), $n, $last) -ForegroundColor $(if ($running) { "Green" } else { "Gray" })
}
if (Test-Path (Join-Path $session "SUMMARY.md")) { Write-Host ""; Get-Content (Join-Path $session "SUMMARY.md") }
