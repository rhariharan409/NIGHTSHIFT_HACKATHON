# SonarQube -> Tirion -> tests -> pull request -> SonarQube gate.
#
#   .\sonar-fix-with-tirion.ps1                 # interactive Tirion session (good for the demo video)
#   .\sonar-fix-with-tirion.ps1 -Headless       # Tirion runs with --prompt and prints its answer
#   .\sonar-fix-with-tirion.ps1 -DryRun         # show the issues and the prompt, change nothing
#   .\sonar-fix-with-tirion.ps1 -PullRequest 17 # only wait for SonarQube's gate on PR #17
#
# After the push it opens the pull-request page, finds the PR you create by itself
# and checks SonarQube every 10 seconds, so there is nothing to type while it waits.
#
# 1. Reads the open SonarQube Cloud issues on main (public API, no token needed).
# 2. Starts a branch from origin/main and hands exactly those issues to Tirion.
# 3. Runs the typecheck and the tests on Tirion's change; stops if anything fails.
# 4. Commits and pushes the branch, then prints the pull-request link.
# 5. Waits for SonarQube's quality gate on that pull request. Merge only when it passes.
param(
  [string]$Project = "rhariharan409_NIGHTSHIFT_HACKATHON",
  [string]$GitHubRepo = "rhariharan409/NIGHTSHIFT_HACKATHON",
  [string]$Model = "",
  [int]$PullRequest = 0,
  [switch]$Headless,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$Repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
. (Join-Path $PSScriptRoot "lib\nightshift.ps1")
Set-TirionEnv
if ($Model) { $env:TIRION_BUILD_BASE_MODEL = $Model }
$Sonar = "https://sonarcloud.io/api"

function Write-Step([string]$n, [string]$text) { Write-Host ""; Write-Host "== $n. $text ==" -ForegroundColor Cyan }

# Find the open pull request for a branch on GitHub (public API, no token), checking every 10 s.
function Find-PullRequest([string]$branch) {
  $owner = $GitHubRepo.Split("/")[0]
  for ($i = 0; $i -lt 90; $i++) {
    try { $prs = @(Invoke-RestMethod "https://api.github.com/repos/$GitHubRepo/pulls?state=open&head=$($owner):$branch") } catch { $prs = @() }
    if ($prs.Count -gt 0) { Write-Host "  found pull request #$($prs[0].number): $($prs[0].title)" -ForegroundColor Green; return [int]$prs[0].number }
    if ($i % 3 -eq 0) { Write-Host "  waiting for you to click 'Create pull request' (checking every 10 s)" }
    Start-Sleep -Seconds 10
  }
  return 0
}

function Wait-Gate([int]$pr) {
  Write-Step 5 "Waiting for SonarQube's quality gate on pull request #$pr"
  for ($i = 0; $i -lt 120; $i++) {
    try { $s = (Invoke-RestMethod "$Sonar/qualitygates/project_status?projectKey=$Project&pullRequest=$pr").projectStatus } catch { $s = $null }
    if ($s -and $s.status -ne "NONE") {
      foreach ($c in $s.conditions) { Write-Host ("  {0,-6} {1,-36} {2}" -f $c.status, $c.metricKey, $c.actualValue) }
      if ($s.status -eq "OK") { Write-Host "Quality gate PASSED on PR #$pr. It is safe to merge." -ForegroundColor Green; return }
      Write-Host "Quality gate FAILED on PR #$pr. Do not merge; fix what it lists first." -ForegroundColor Red; return
    }
    if ($i % 3 -eq 0) { Write-Host "  SonarQube is still analysing PR #$pr (checking every 10 s)" }
    Start-Sleep -Seconds 10
  }
  Write-Host "Gave up waiting after 20 minutes. Check the PR's SonarQube check on GitHub." -ForegroundColor Yellow
}

if ($PullRequest -gt 0) { Wait-Gate $PullRequest; exit 0 }

Write-Step 1 "Open SonarQube Cloud issues on main ($Project)"
$res = Invoke-RestMethod "$Sonar/issues/search?componentKeys=$Project&branch=main&resolved=false&types=CODE_SMELL,BUG,VULNERABILITY&ps=100"
$issues = @($res.issues)
if ($issues.Count -eq 0) { Write-Host "No open issues on main. Nothing to hand to Tirion." -ForegroundColor Green; exit 0 }
$list = foreach ($i in $issues) {
  $file = $i.component.Substring($i.component.IndexOf(":") + 1)
  "- $($file):$($i.line) [$($i.severity) $($i.rule)] $($i.message)"
}
$list | ForEach-Object { Write-Host "  $_" }

$prompt = @"
SonarQube Cloud reports these open issues on the main branch of this repository:

$($list -join "`n")

Fix every one of them in place, without changing what the code does:
- For the regular-expression issues (S8786), rewrite the pattern or the parsing so it cannot backtrack super-linearly, and keep exactly the same matches for normal input.
- Keep each change as small as possible. Do not touch nightshift-events/audit-logs/, tests or fixtures.
- When you are done, run "npm run typecheck" and "npm test" in the repository root and make sure both pass.
- Do not commit or push; the caller reviews, tests and commits your change.
Finish with one line per issue saying what you changed.
"@

if ($DryRun) {
  Write-Step 2 "Prompt that Tirion would get (dry run: nothing changed)"
  Write-Host $prompt
  exit 0
}

Write-Step 2 "New branch from origin/main"
Push-Location $Repo
try {
  if (git status --porcelain) { throw "The repository has uncommitted changes. Commit or stash them first." }
  git fetch -q origin
  $branch = "tirion/sonar-fix-" + (Get-Date -Format "yyyyMMdd-HHmm")
  git checkout -q -B $branch origin/main
  Write-Host "  on $branch"

  Write-Step 3 "Tirion fixes the $($issues.Count) SonarQube issue(s) (model $env:TIRION_BUILD_BASE_MODEL)"
  if ($Headless) {
    & $env:TIRION_BIN -C $Repo --prompt $prompt --access workspace --prompt-permission-mode allow-and-record
  } else {
    Write-Host "  Tirion opens with the issues as its first message. When it says it is done, exit Tirion to continue." -ForegroundColor Yellow
    & $env:TIRION_BIN -C $Repo $prompt
  }
  $changed = @(git diff --name-only)
  if ($changed.Count -eq 0) { throw "Tirion changed no files." }
  $bad = $changed | Where-Object { $_ -like "nightshift-events/audit-logs/*" }
  if ($bad) { throw "Tirion touched the audit logs ($($bad -join ', ')). Refusing to continue." }
  git --no-pager diff --stat

  Write-Step 4 "Checks on Tirion's change: typecheck and tests"
  npm run typecheck
  if ($LASTEXITCODE -ne 0) { throw "Typecheck failed. Nothing was committed; the branch $branch has Tirion's change for you to look at." }
  npm test
  if ($LASTEXITCODE -ne 0) { throw "Tests failed. Nothing was committed; the branch $branch has Tirion's change for you to look at." }
  foreach ($f in $changed | Where-Object { $_ -match '\.(mjs|js)$' }) { node --check $f; if ($LASTEXITCODE -ne 0) { throw "$f does not parse." } }

  git add -- $changed
  git commit -q -m "Fix $($issues.Count) SonarQube Cloud issue(s) on main, made by Tirion" -m ($list -join "`n") -m "Change written by Tirion ($env:TIRION_BUILD_BASE_MODEL); typecheck and tests passed before commit."
  git push -q -u origin $branch
  if ($LASTEXITCODE -ne 0) { throw "Push failed." }
  $url = "https://github.com/$GitHubRepo/compare/main...$($branch)?expand=1"
  Write-Host ""
  Write-Host "Pushed $branch. Open the pull request here:" -ForegroundColor Green
  Write-Host "  $url"
  Start-Process $url
} finally { Pop-Location }

Write-Host ""
Write-Host "Create the pull request in the browser; this script finds it by itself." -ForegroundColor Yellow
$pr = Find-PullRequest $branch
if ($pr -gt 0) { Wait-Gate $pr } else { Write-Host "No pull request found for $branch after 15 minutes. Run again with -PullRequest <number>." -ForegroundColor Yellow }
