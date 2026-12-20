# Open the Tirion portal (command center) in its own window, then run the preflight report here.
param([switch]$NoPortal)
if (-not $NoPortal) {
  Start-Process powershell -ArgumentList '-NoExit', '-Command', "& 'E:\Tools\Tirion\tirion.exe' -C 'E:\Nightshift_hackathon' command-center"
  Write-Host "Opened the Tirion portal (command center) in a new window."
}
node (Join-Path $PSScriptRoot "preflight.mjs")
exit $LASTEXITCODE
