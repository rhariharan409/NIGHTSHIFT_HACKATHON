# Night shift events

Three overnight desks run by an Omega team and Tirion, each writing a
hash-chained audit log of every action.

| Desk | What it does |
|---|---|
| `issue-triage-desk/` | Omega labels new issues, spots duplicates and reproduces bugs; Tirion drafts fixes for the simple ones; SonarCloud checks each draft. |
| `overnight-incident-watcher/` | Omega watches the service logs and writes a short note on each incident; Tirion drafts a fix, checked by SonarCloud, queued for morning approval (`approve.ps1`). |
| `docs-drift-fixer/` | After each merge, Omega compares the code with the docs; Tirion rewrites the docs where they no longer match, verified by `doccheck.mjs`. |

Each desk works on its own sample repository (`template/`) and a simulated feed
(`feed/`: issues, log bursts, merges), so a run is reproducible.

## Run

```powershell
.\preflight.ps1                       # Gemini key quota per model, Tirion usage, Omega <-> Tirion link
.\start-nightshift.ps1                # 5-minute session (whole feed squeezed in)
.\start-nightshift.ps1 -Minutes 360   # full 6-hour night
.\nightshift-status.ps1               # running? audit records so far
.\watch-audit.ps1                     # live combined audit timeline
.\stop-nightshift.ps1                 # stop early (logged as desk.stopped)
.\add-gemini-key.ps1                  # store a new Gemini key in Omega and Tirion
.\overnight-incident-watcher\approve.ps1   # morning approvals
```

Requires Node 24+, Git, the `omega` CLI (npm) and `tirion.exe`; both use a Google
Gemini key. SonarCloud is optional: set `SONAR_TOKEN`, `SONAR_ORGANIZATION` and
`SONAR_PROJECT_KEY`. Desk paths resolve from the checkout. Put Tirion on PATH or set TIRION_BIN to its executable. Set OMEGA_LAUNCHER if Omega is installed outside the default Windows npm prefix. If the project already has a working Tirion profile, set TIRION_HOME to that profile directory before preflight and launch. Add -NoViewer to the start command for unattended sessions.

## Audit logs

`audit-logs/20261220-210048/` is a 5-minute session (20 Dec 2026):

- `SUMMARY.md`: all three audit chains intact (101 + 53 + 31 records); 9 issues triaged
  with 3 verified fixes, 3 incidents with 2 fixes awaiting approval, 2 merges with 1 docs fix;
  Tirion spend about $0.08.
- `timeline.log`: every desk's events in one stream (UTC).
- `<desk>/audit.jsonl`: per-desk hash chain; check it with `node <desk>/verify-audit.mjs`
  after copying the log into that desk's `runs/<id>/` folder, or read `SUMMARY.md`.
