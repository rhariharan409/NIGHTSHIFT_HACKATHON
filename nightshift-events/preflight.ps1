# Open the Tirion portal (command center) in its own window, then run the preflight report here.
param([switch]$NoPortal)
if (-not $NoPortal) {
  $tirion = if ($env:TIRION_BIN) { $env:TIRION_BIN } else { "tirion" }
  Start-Process -FilePath $tirion -WorkingDirectory $PSScriptRoot -ArgumentList "command-center"
  Write-Host "Opened the Tirion portal (command center) in a new window."
}
node (Join-Path $PSScriptRoot "preflight.mjs")
exit $LASTEXITCODE
