# Gemini API keys for the night shift.
#
#   .\add-gemini-key.ps1          store a NEW key in Omega and Tirion now (as before);
#                                 running desks retry benched models on it
#   .\add-gemini-key.ps1 -Pool    add a SPARE key to the pool; the supervisor switches
#                                 to it by itself when the current key runs out of quota
#   .\add-gemini-key.ps1 -List    show how many pool keys there are (fingerprints only)
#
# Create keys yourself, signed in to your Google account:
#   https://aistudio.google.com/apikey  ->  Create API key
# A key in the SAME Google Cloud project shares that project's quota, so a spare
# key only helps if it is in another project ("Create API key in new project"),
# or enable billing on the project, which is what really lifts the limit.
# Keys are typed hidden, never printed, and kept outside the project folder in
# %USERPROFILE%\.nightshift\gemini-keys.txt (so they are never zipped or committed).
param([switch]$Pool, [switch]$List)

$dir = Join-Path $env:USERPROFILE ".nightshift"
$file = Join-Path $dir "gemini-keys.txt"
function Get-Fp([string]$k) { $h = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($k)); (($h | ForEach-Object { $_.ToString("x2") }) -join "").Substring(0, 8) }

if ($List) {
  $keys = if (Test-Path $file) { @(Get-Content $file | Where-Object { $_.Trim() -and -not $_.StartsWith("#") }) } else { @() }
  Write-Host "Key pool: $($keys.Count) key(s) in $file"
  $i = 0; foreach ($k in $keys) { $i++; Write-Host ("  #{0}  fingerprint {1}" -f $i, (Get-Fp $k.Trim())) }
  exit 0
}

$secure = Read-Host $(if ($Pool) { "Paste the SPARE Gemini API key for the pool" } else { "Paste the new Gemini API key" }) -AsSecureString
$key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim()
if (-not $key -or $key.Length -lt 20) { Write-Host "No key entered; nothing changed." -ForegroundColor Yellow; exit 1 }

if ($Pool) {
  New-Item -ItemType Directory -Force $dir | Out-Null
  $existing = if (Test-Path $file) { @(Get-Content $file) } else { @() }
  if ($existing -contains $key) { Write-Host "That key is already in the pool." -ForegroundColor Yellow; exit 0 }
  Add-Content -Path $file -Value $key -Encoding ascii
  # Only this Windows user may read the file.
  icacls $file /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
  $n = @(Get-Content $file | Where-Object { $_.Trim() -and -not $_.StartsWith("#") }).Count
  Write-Host ("Added to the pool as #{0} (fingerprint {1}). Pool size: {0}." -f $n, (Get-Fp $key)) -ForegroundColor Green
  $key = $null
  exit 0
}

$tirion = if ($env:TIRION_BIN) { $env:TIRION_BIN } elseif (Test-Path "E:\Tools\Tirion\tirion.exe") { "E:\Tools\Tirion\tirion.exe" } else { "tirion" }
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
