# Shared helpers for the night-shift PowerShell scripts (dot-source this file).
# Paths work in the repository (six-events app = repository root) and in a
# local copy (six-events\ beside the desks).
$script:NsRoot = Split-Path $PSScriptRoot -Parent
$script:Desks = "issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk", "six-events"

function Get-SixRoot {
  $side = Join-Path $script:NsRoot "six-events"
  if (Test-Path (Join-Path $side "shift\run.ts")) { return $side }
  return (Split-Path $script:NsRoot -Parent)
}
function Get-DeskDir([string]$desk) { if ($desk -eq "six-events") { Get-SixRoot } else { Join-Path $script:NsRoot $desk } }
function Get-DeskScript([string]$desk) { if ($desk -eq "six-events") { "run.ts" } else { "desk.mjs" } }
function Get-DeskRunFilter([string]$desk, [string]$tag) { if ($desk -eq "six-events") { "*-$tag-*" } else { "*-$tag" } }
function Quote-Arg([string]$s) { if ($s -match '\s') { '"' + $s + '"' } else { $s } }

# Tirion for the six-events reviews: TIRION_BIN if set, else the usual install
# places, else whatever "tirion" is on PATH. Gemini through the google profile.
function Set-TirionEnv {
  if (-not $env:TIRION_BIN) {
    foreach ($c in "E:\Tools\Tirion\tirion.exe", (Join-Path $env:LOCALAPPDATA "Programs\tirion\tirion.exe")) { if (Test-Path $c) { $env:TIRION_BIN = $c; break } }
    if (-not $env:TIRION_BIN) { $env:TIRION_BIN = "tirion" }
  }
  if (-not $env:TIRION_BUILD_PROVIDER_PROFILE) { $env:TIRION_BUILD_PROVIDER_PROFILE = "google" }
  if (-not $env:TIRION_BUILD_BASE_MODEL) { $env:TIRION_BUILD_BASE_MODEL = "gemini-3.5-flash-lite" }
}

function Get-DeskArgs([string]$desk, [string]$tag, [int]$minutes, [int]$interval, [switch]$Resume) {
  if ($desk -eq "six-events") {
    return @("node_modules\tsx\dist\cli.mjs", "shift\run.ts", "--tirion", "--shift", $tag, "--minutes", $minutes, "--interval", $interval)
  }
  $a = @("desk.mjs")
  if ($Resume) { $a += "--resume" }
  $a += @("--minutes", $minutes, "--kind", $tag)
  if ($minutes -le 30) { $a += @("--fit-feed", "--heartbeat", "1", "--poll", "10") }
  return $a
}

# Stop a process only if it is node running our script (PIDs get reused).
function Stop-OurNode([int]$procId, [string]$script) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
  if ($proc -and $proc.Name -eq "node.exe" -and $proc.CommandLine -match [regex]::Escape($script)) { taskkill /PID $procId /T /F | Out-Null; return $true }
  return $false
}

function Start-Supervisor([string]$session) {
  Remove-Item (Join-Path $session "STOPPING") -ErrorAction SilentlyContinue
  $sv = Start-Process -FilePath "node" -ArgumentList @("supervisor.mjs", (Quote-Arg $session)) -WorkingDirectory $script:NsRoot -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $session "supervisor.console.log") -RedirectStandardError (Join-Path $session "supervisor.console.err.log") -PassThru
  Set-Content -Path (Join-Path $session "supervisor.pid") -Value $sv.Id -Encoding ascii
  return $sv.Id
}
