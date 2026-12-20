# Live audit terminal: follows the combined timeline of all three desks.
param([string]$Session)
if (-not $Session) { $Session = Join-Path $PSScriptRoot ("audit-logs\" + (Get-Content (Join-Path $PSScriptRoot "audit-logs\CURRENT")).Trim()) }
$host.UI.RawUI.WindowTitle = "Night shift audit log - $(Split-Path $Session -Leaf)"
$t = Join-Path $Session "timeline.log"
Write-Host "Following $t  (Ctrl+C to stop watching; the desks keep running)" -ForegroundColor Cyan
while (-not (Test-Path $t)) { Start-Sleep 1 }
Get-Content $t -Wait | ForEach-Object {
  $color = if ($_ -match 'failed|gave_up|crashed|error|benched|BROKEN') { "Red" } elseif ($_ -match 'verified=true|fix_merged|omega.result|tirion.result|INTACT') { "Green" } elseif ($_ -match 'heartbeat') { "DarkGray" } elseif ($_ -match '^#') { "Cyan" } else { "Gray" }
  Write-Host $_ -ForegroundColor $color
  if ($_ -match 'Session finished') { Write-Host "`n"; Get-Content (Join-Path $Session "SUMMARY.md") | Write-Host -ForegroundColor White }
}
