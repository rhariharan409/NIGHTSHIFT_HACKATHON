# Start the issue triage desk in the background for a full run (6 hours by default).
# Optional SonarCloud: set SONAR_TOKEN, SONAR_ORGANIZATION and SONAR_PROJECT_KEY first.
param([int]$Minutes = 360, [double]$Scale = 1)

$root = $PSScriptRoot
$logDir = Join-Path $root "runs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$out = Join-Path $logDir "console-$stamp.log"
$err = Join-Path $logDir "console-$stamp.err.log"

$p = Start-Process -FilePath "node" -ArgumentList @("desk.mjs", "--minutes", $Minutes, "--scale", $Scale) `
  -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
Set-Content -Path (Join-Path $logDir "desk.pid") -Value $p.Id -Encoding ascii
Write-Host "Triage desk started: PID $($p.Id), $Minutes minutes. Console log: $out"
Write-Host "Check on it with .\status-desk.ps1; stop it early with .\stop-desk.ps1"
