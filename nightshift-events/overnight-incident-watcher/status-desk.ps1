# Show whether the desk is running, the latest audit events and the report.
$root = $PSScriptRoot
$pidFile = Join-Path $root "runs\desk.pid"
if (Test-Path $pidFile) {
  $deskPid = [int](Get-Content $pidFile)
  $proc = Get-Process -Id $deskPid -ErrorAction SilentlyContinue
  if ($proc) { Write-Host "Desk running: PID $deskPid, started $($proc.StartTime)" } else { Write-Host "Desk not running (last PID $deskPid)" }
}
$run = (Get-Content (Join-Path $root "runs\LATEST")).Trim()
Write-Host "Run: $run`n--- last 15 audit events ---"
Get-Content (Join-Path $root "runs\$run\audit.jsonl") -Tail 15 | ForEach-Object {
  $r = $_ | ConvertFrom-Json
  $issue = if ($r.ref) { "[$($r.ref)]" } else { "" }
  "{0}  {1,-16} {2} {3}" -f $r.ts, $r.actor, $r.event, $issue
}
Write-Host "`n--- report ---"
Get-Content (Join-Path $root "runs\$run\report.md")
Write-Host "`n--- audit chain ---"
node (Join-Path $root "verify-audit.mjs") $run
