# Store a NEW Gemini API key in both Omega and Tirion, then tell the running
# desks to retry the models that had run out of quota.
#
# 1. Create the key yourself (signed in to your Google account):
#      https://aistudio.google.com/apikey  ->  Create API key
#    A key in the SAME Google Cloud project shares that project's quota.
#    Pick "Create API key in new project", or enable billing, to get fresh quota.
# 2. Run:  .\add-gemini-key.ps1      (the key is typed hidden and never printed)
$secure = Read-Host "Paste the new Gemini API key" -AsSecureString
$key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if (-not $key -or $key.Length -lt 20) { Write-Host "No key entered; nothing changed." -ForegroundColor Yellow; exit 1 }

$tirion = if ($env:TIRION_BIN) { $env:TIRION_BIN } else { "tirion" }
$key | & $tirion auth set google | Out-Null
$t = $LASTEXITCODE
$launcher = if ($env:OMEGA_LAUNCHER) { $env:OMEGA_LAUNCHER } else { Join-Path $env:APPDATA "npm/node_modules/@future-agi/omega/omega-launch.cjs" }
& node $launcher login google --api-key --key $key | Out-Null
$o = $LASTEXITCODE
$key = $null

Write-Host ("Tirion: " + $(if ($t -eq 0) { "key stored" } else { "FAILED (exit $t)" }))
Write-Host ("Omega : " + $(if ($o -eq 0) { "key stored" } else { "FAILED (exit $o)" }))
if ($t -eq 0 -and $o -eq 0) {
  Set-Content -Path (Join-Path $PSScriptRoot ".gemini-key-rotated") -Value (Get-Date -Format o) -Encoding ascii
  Write-Host "Running desks will pick up the new key on their next model call." -ForegroundColor Green
  Write-Host "Checking it now..."
  node (Join-Path $PSScriptRoot "preflight.mjs")
}
