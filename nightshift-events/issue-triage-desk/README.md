# Issue triage desk

An Omega team labels new issues, spots duplicates and reproduces bugs. Tirion
drafts fixes for the simple ones, and SonarCloud checks each draft. Every action
is written to a hash-chained audit log for the run (6 hours by default).

## Pipeline, per issue

| Step | Who | What it does |
|---|---|---|
| 1. Intake | simulated GitHub feed | `feed/issues.json` releases 14 issues over about 5 hours |
| 2. Label | Omega `triage-labeler` | type, labels, area, severity, simple yes/no |
| 3. Duplicates | Omega `triage-deduper` | compares against every earlier issue; closes as duplicate at ≥ 0.75 confidence |
| 4. Reproduce | Omega `triage-reproducer` | writes an assert script; the desk runs it under `node --permission` (read-only, no child processes) |
| 5. Fix | Tirion (headless) | simple and reproduced bugs only: a branch `fix/issue-N` in the sandbox repo |
| 6. Verify | desk | reruns the **original** repro and `node --test`; checks only `src/` and `test/` changed |
| 7. Quality gate | SonarCloud | scans the fix branch and records the quality gate (skipped until configured) |
| 8. Labels | desk | read-only mode: labels are proposed in the log, nothing is posted to GitHub |

## Run it

```powershell
cd E:\Nightshift_hackathon\issue-triage-desk
.\start-desk.ps1                 # 6-hour run in the background
.\status-desk.ps1                # running? last events, report, audit-chain check
.\stop-desk.ps1                  # stop early (logged as desk.stopped)
node verify-audit.mjs            # check the latest run's audit chain
```

Quick trial: `node desk.mjs --minutes 40 --scale 600 --max-issues 4 --exit-when-idle`.

## SonarCloud

Create a project on sonarcloud.io, then before `start-desk.ps1`:

```powershell
$env:SONAR_TOKEN = "<token>"; $env:SONAR_ORGANIZATION = "<org>"; $env:SONAR_PROJECT_KEY = "<key>"
```

The scanner (`@sonar/scan` through npx) downloads its own Java runtime on first use.
It uploads the sample `tinyshop` code, nothing else.

## What a run leaves in `runs/<run-id>/`

- `audit.jsonl`: one record per action: `seq, ts, actor, event, issue, data, prev, hash`.
  Each `hash` is SHA-256 of the record and chains to the previous one, so an edit or a
  deletion shows up in `verify-audit.mjs`.
- `report.md`: one table row per issue, with totals and Tirion cost.
- `state.json`: the desk's full state.
- `tinyshop/`: the sample repo; `git branch` lists the drafted fixes.
- `artifacts/issue-N/`: the issue, Omega's repro script, Tirion's result JSON and stderr, `fix.patch`, Sonar log.

## Models

Omega and Tirion both use the Google key already stored for them, with fallbacks
when a model is busy (`config.json`). Tirion runs with workspace access, no subagents,
and approvals recorded (`--prompt-permission-mode allow-and-record`; network asks are refused).

## Moving to a real GitHub repo

Swap the feed reader in `main()` for the GitHub issues API (a fine-grained token
with read-only Issues access is enough for read-only mode), and point `SANDBOX`
at a clone of the repo.
