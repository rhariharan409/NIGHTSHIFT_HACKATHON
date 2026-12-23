# Open the Night Shift UI (http://127.0.0.1:4000), starting its server if it
# is not running yet. The UI only listens on this machine.
#   .\start-ui.ps1            open the Night Session page
#   .\start-ui.ps1 -Page archive
param([string]$Page = "night")
$ns = $PSScriptRoot
# The UI lives in ui\ at the repository root (or beside the desks in a local copy).
$ui = if (Test-Path (Join-Path $ns "ui\server.mjs")) { Join-Path $ns "ui" } else { Join-Path (Split-Path $ns -Parent) "ui" }
$up = $false
try { $up = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:4000/api/night/sessions").StatusCode -eq 200 } catch {}
if (-not $up) {
  $p = Start-Process -FilePath "node" -ArgumentList "server.mjs" -WorkingDirectory $ui -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $ui "server.console.log") -RedirectStandardError (Join-Path $ui "server.console.err.log") -PassThru
  Set-Content -Path (Join-Path $ui "server.pid") -Value $p.Id -Encoding ascii
  Start-Sleep 2
  Write-Host "UI server started (PID $($p.Id))."
}
Start-Process "http://127.0.0.1:4000/v2/index.html#/$Page"
Write-Host "UI: http://127.0.0.1:4000/v2/index.html#/$Page"
