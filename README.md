# Night Shift

Night Shift is a crew of Omega agents that does recurring developer chores while
the team sleeps. Omega agents find and triage the work and hand every code or
docs change to Tirion. Tirion writes the change, and the change has to pass its
own repro and tests before it is kept. Once SonarQube Cloud is configured,
nothing merges until the quality gate passes. Every action goes into a
hash-chained audit log. If the process is killed mid-job, it carries on from
its last checkpoint.

## The ten overnight events

| # | Event | Omega's job | Tirion's job | What has to pass before a change is kept |
|---|---|---|---|---|
| 1 | Issue triage desk | label new issues, spot duplicates, write a repro | draft a fix for the simple bugs | repro + tests, SonarQube gate |
| 2 | Overnight incident watcher | read log bursts, open incidents, write a note | draft a fix | repro + tests, SonarQube gate, human approval |
| 3 | Docs drift fixer | after each merge, compare code with docs | rewrite the docs that no longer match | doc examples run, tests, SonarQube gate before merge |
| 4 | Alerts triage | group noisy alerts | review / draft a runbook step | human review |
| 5 | Deployment (config) drift | compare manifests with what runs | review the drift fix | human review |
| 6 | Pull request babysitter | find PRs with failed checks | draft the fix guidance | CI + SonarQube on the PR |
| 7 | Tech debt night crew | read the code and the **open SonarQube issues** | review / fix the safe ones | typecheck + tests, gate stays green |
| 8 | Dependency night watch | classify outdated / vulnerable packages | apply safe patch and minor updates | typecheck + tests |
| 9 | Flaky test hunter | rerun tests, find the random failures | fix the root cause | 10 passing runs in a row |
| 10 | SonarQube fix desk (this repository) | read each open SonarQube issue on `main` and the code around it, decide if it is safe to fix unattended, write the plan | fix it on its own branch | only that file changed, typecheck + tests, then a pull request that is **merged only if SonarQube's quality gate passes on it** |

Events 1-3 and 10 are the desks in [`nightshift-events/`](nightshift-events/README.md). Events 4-9 are the six sources of the shift app in `shift/`.

The SonarQube fix desk works on this real repository: every code change in its pull requests is written by Tirion, picked and planned by an Omega agent, and merged by the desk only after SonarQube Cloud passes the pull request. It uses the GitHub login git already has on the machine (never logged).

## Run the night (Windows, PowerShell)

```powershell
npm ci
cd nightshift-events
.\preflight.ps1                        # Gemini quota, Tirion and Omega check
.\start-nightshift.ps1 -Minutes 360    # 6-hour night: all 10 events + supervisor + live audit window
.\nightshift-status.ps1                # what is running
.\start-ui.ps1                         # dashboard at http://127.0.0.1:4000 (this machine only)
.\stop-nightshift.ps1                  # stop early
```

The **supervisor** runs the night unattended. It restarts a crashed process
from its checkpoint and switches to a spare Gemini key from
`%USERPROFILE%\.nightshift\gemini-keys.txt` (add one with
`.\add-gemini-key.ps1 -Pool`) when quota runs out. It keeps Windows awake and,
at the end of the night, writes `MORNING-REPORT.md`, `TOOL-USAGE.md` and the
submission zip `audit-logs\nightshift-audit-<session>.zip`.

## Pull-the-plug test

```powershell
.\pull-plug.ps1            # hard-kill everything mid-job (no clean shutdown)
.\resume-nightshift.ps1    # carry on from where each event stopped
.\demo-pull-plug.ps1       # the same steps, narrated, for a recording
node verify-session.mjs    # every audit chain intact, and what each event resumed from
```

On restart, each desk reopens its run and continues the same audit chain,
recording `desk.resumed`. It skips the items it already finished and cleans up
the half-done git branch of the item that was cut off. Only that item is
redone, and saved Omega answers are reused. The original end time is kept. A
log line torn by the kill is dropped and recorded as `audit.repaired`. The
shift app resumes from its SQLite checkpoint.

## Audit logs and reports

Each session is stored in `nightshift-events/audit-logs/<session>/`:

- `timeline.log`: all events in one stream.
- One `audit.jsonl` hash chain per event.
- `SUMMARY.md` and `MORNING-REPORT.md`: the handover, including what went wrong.
- `TOOL-USAGE.md`: Omega calls by role, and Tirion sessions, tool calls, verification and cost.
- `tirion-sessions/`: Tirion's own session transcripts.
- The supervisor's own log.

The zip adds `VERIFY.txt` and a SHA-256 manifest.

## SonarQube Cloud

- **Main branch:** the repository is analysed by SonarQube Cloud. The settings are in
  `.sonarcloud.properties`. The deliberately broken sample projects the agents repair
  are excluded from analysis; the event's quality gate itself is not changed.
- **Agents read SonarQube:** set `SONAR_PROJECT` to the public project key. The tech
  debt crew then reads the open SonarQube issues on `main`, and Tirion reviews the
  safe ones.
- **Gate before merge:** set `SONAR_TOKEN`, `SONAR_ORGANIZATION` and
  `SONAR_PROJECT_KEY` to a separate sandbox project. The desks then scan each Tirion
  change and refuse to merge it unless the gate is OK (`merge.blocked_by_sonar`).

## How this was built

- The team planned and reviewed everything.
- Codex implemented the initial shift workflow.
- Tirion contributed the PR failure guidance. At run time, Tirion writes every fix
  and docs update and every review; each Tirion session is recorded in
  `TOOL-USAGE.md` and `tirion-sessions/`.
- Claude Code helped with the restart/resume support, the supervisor, the
  dashboard integration and the reports.

---

The offline demo checks alerts, Kubernetes drift, PRs, technical debt, dependencies and flaky tests. Run it with Node 22.18+ and npm from this directory.

```powershell
npm ci
npm start
npm test
npm run typecheck
Get-Content -Encoding UTF8 runs/demo-default-all-local/report.md
```

To replay the three-desk session, read the [recorded outcomes](nightshift-events/audit-logs/20261220-210048/SUMMARY.md) and [timestamped timeline](nightshift-events/audit-logs/20261220-210048/timeline.log). To run the desks on Windows, follow the [desk setup](nightshift-events/README.md).

The demo uses synthetic checkout data in `shift/demo.json`. Use `npm start -- --source alerts`, `--source drift` or `--source prs` for one check. Omega uses a deterministic routing policy to execute a registered detector tool and a separate review tool for each finding. Each completed invocation has an Omega run ID in events.log. SQLite stores checkpoints and reusable proposals. Offline reviews produce checklists.

Run `npm start -- --tirion --shift trial` for model-assisted reviews. When GEMINI_API_KEY is set and no explicit Tirion home or build profile is selected, the app creates a private project configuration in .omega/tirion that references the environment variable by name. The default model is gemini-3.1-flash-lite. Set TIRION_BUILD_BASE_MODEL to override it. A configured TIRION_HOME or TIRION_BUILD_PROVIDER_PROFILE takes precedence. The CLI sends the finding and recommended checks to the provider, which may incur charges. Tool access is disabled for drafting. Review the output before acting. Failed drafts retain local guidance and can retry next cycle. Use a fresh shift name to regenerate cached results.

## Live inputs

Set the variables for each enabled source in the shell. Each cycle rereads the snapshots, so keep them current with your own export process. For alerts supply an Alertmanager JSON webhook body containing an alerts array. SHIFT_WINDOW_MINUTES controls grouping (default 15). Service, environment, cluster, namespace and alert name separate incidents. Resolutions supersede duplicate firing events and only active severity affects priority.

Kubernetes inputs accept UTF-8 YAML or JSON, including multi-document YAML and Lists. Compare deployments by namespace and name, including declared images, resource requests, limits and replicas. An observed HorizontalPodAutoscaler targeting the deployment suppresses replica comparisons. To read the cluster directly, set SHIFT_CONTEXT to an explicit kubectl context and leave SHIFT_LIVE unset. This requires permission to list deployments and HPAs across namespaces.

```powershell
$env:SHIFT_REPO = "rhariharan409/NIGHTSHIFT_HACKATHON"
npm start -- --live --source prs
$env:SHIFT_ALERTS = "C:\snapshots\alerts.json"
$env:SHIFT_DESIRED = "C:\snapshots\desired.json"
$env:SHIFT_LIVE = "C:\snapshots\observed.json"
$env:SONAR_PROJECT = "your-public-sonarcloud-project-key"
npm start -- --live --shift night1 --minutes 360 --interval 300
```

The GitHub reader checks open PRs for failed check runs and commit statuses on the current head SHA, then verifies the PR is still open at that revision. An optional GITHUB_TOKEN raises the API limit. SonarQube Cloud reports the public main branch gate separately from PR checks. An unavailable source is recorded and the remaining sources continue.

## Restart and review

Use the same command and inputs to resume an interrupted shift. Each mode, shift name, source selection and drafting mode has a separate folder under `runs/`. SQLite stores the shift deadline, completed sources, pending findings and review receipts. A new shift name starts fresh. To rehearse recovery, stop after a source checkpoint and restart. Confirm the log skips the completed source. Use a separate continuous six-hour run for submission. Keep raw state private and review logs before sharing.

The latest cycle is in `report.md`, with all snapshots in `history.md` and timestamped events in `events.log`. A draft interrupted before its receipt was saved may be generated again. No automatic merges or cluster changes occur.

For a reviewed patch, apply it and run the relevant tests locally. Create one commit directly on top of the expected revision. Preview with `npm run publish:reviewed -- --base BASE_SHA --commit FIX_SHA --pr 17` using full commit IDs. Omit `--pr 17` to create a draft reconciliation PR against the default branch. Adding `--approve` pushes the reviewed commit with a lease and requires Git write access. Opening a draft PR also requires GITHUB_TOKEN. Check CI and SonarQube for that revision before merging.

See "How this was built" above. The original generated Omega smoke project below uses `npm run smoke` and retains its separate scaffold release checks.

## Original Omega scaffold

Generated by `omega init`.

Run it: `npm install && omega dev` (`omega dev` opens Studio in your browser, or prints a link to open).

## Install

```bash
npm install
```



## Run

```bash
npm install
npm run smoke
npm run typecheck
omega validate --spec omega.agent.json --json
omega workflow validate omega.workflow.json --json
```

`omega run` executes the spec against the declarations in `omega.capabilities.json`; `npm run smoke`
runs the same agent through the SDK with the real implementations in `tools.ts`. Replace a stub in
`tools.ts` and delete its entry from `omega.capabilities.json` to move a capability from declared
to implemented.

Model id: `echo`.

## What Was Created

- `omega.agent.json`: portable agent spec for `my-night-shift`.
- `omega.capabilities.json`: declares the tools and skills the spec references, so `omega run` can execute this project. The tools are stubs; they return a receipt marked `stubbed` and never do real work.
- `omega.workflow.json`: executable workflow graph.
- `omega.blueprint.json`: visual Builder graph.
- `omega.eval.json`: first deterministic eval suite.
- `omega.simulation.json`: first operator rehearsal.
- `.omega/first-run.json`: generated first-run proof posture for the model credential and the sandbox.
- `.omega/first-run-evidence.json`: local evidence packet for credential availability and trace/eval/simulation/release receipt refs.
- `.omega/framework/my-night-shift/omega.framework.json`: portable framework bundle with release command plan.
- `quickstart.ts`: runnable local app entrypoint.
- `tools.ts`: generated tool stubs with evidence and approval annotations.
- `skills.ts`: generated skill manifests for every skill the spec declares.
- `scripts/check-scaffold.ts`: release guard that fails while generated tool stubs remain.

The scaffold is generated from the brief, so tools, skills, memory policy, approval flow, sandbox posture, tool contracts, and first proof cases are already shaped around the intended job.

## Release

Needed only before you deploy, not to try the agent. Check what is still missing:

```bash
omega first-run status --json
omega framework check .omega/framework/my-night-shift/omega.framework.json --json
omega framework commands .omega/framework/my-night-shift/omega.framework.json --script
```

After a workflow run, an eval and a simulation, record their ids. Replace `trace_id`, `eval_id`, `simulation_id` and `release_id` with yours; never pass a credential as an id:

```bash
omega first-run evidence --workflow-run trace_id --eval-result eval_id --simulation-result simulation_id --release release_id --json
```

`omega first-run status` lists each deploy check and what is still missing.

## First Run Posture

Score: 71%

- Model Credential: ready. Set the model secret before switching from the echo model to a hosted one.
- Sandbox Posture: blocked. Fix: start Docker (docker version did not answer) and re-run omega init (without --sandbox local), which then writes a docker sandbox, or opt in to full network by setting "network": "full" in omega.agent.json.
- Trace Path: ready. Run the workflow with streaming enabled and keep the emitted run id for review.
- Proof Gates: ready. Run eval, simulation, and workflow checks before release promotion.
- Release Packet: needs_review. Create a development release only after first-run evidence is captured and .omega/framework/my-night-shift/omega.framework.json passes.

## Sandbox

`omega dev` and `omega run` work now. Only the agent's shell commands can't run on this host.

One cause and one fix for each sandbox, safest first for this host. A fix that re-runs `omega init` needs `--force`, which rewrites the generated files, so commit or copy your edits first. Run it in this folder.

- **none**: the agent gets no shell commands at all. Fix: re-run `omega init --sandbox none --force`.
- **remote** (E2B or Daytona): runs the agent's shell commands in a remote sandbox from that provider, with full network; the agent's commands and the files they touch go to that provider. It needs an API key. Fix: in the shell you run `omega` from, read the key with the input hidden (paste it at the prompt and press Enter), then check it is set without showing it. In bash, type `read -rsp 'E2B_API_KEY: ' E2B_API_KEY && export E2B_API_KEY`, then `[ -n "$E2B_API_KEY" ] && echo 'E2B_API_KEY is set' || echo 'E2B_API_KEY is not set'`. In zsh, type `read -rs E2B_API_KEY'?E2B_API_KEY: ' && export E2B_API_KEY`, then `[ -n "$E2B_API_KEY" ] && echo 'E2B_API_KEY is set' || echo 'E2B_API_KEY is not set'`. In fish, type `read -s -x -P 'E2B_API_KEY: ' E2B_API_KEY`, then `test -n "$E2B_API_KEY"; and echo 'E2B_API_KEY is set'; or echo 'E2B_API_KEY is not set'`. In PowerShell 7.1 or later, type `$env:E2B_API_KEY = Read-Host -MaskInput -Prompt 'E2B_API_KEY'`, then `if ($env:E2B_API_KEY) { 'E2B_API_KEY is set' } else { 'E2B_API_KEY is not set' }`. In other shells, set and export the variable using your shell's hidden-input prompt. Keep the key off the command line. Then re-run `omega init --sandbox remote --sandbox-provider e2b --force`.
- **docker**: Docker did not answer `docker version`. Fix: make `docker version` work, then re-run `omega init --force`.
- **local, full network**: no isolation on this host: the agent's shell commands run as you, can read and change your files and reach any host. The sandbox asks no approval before a command runs; it checks only the `commandAllowlist` in `omega.agent.json`, and an interpreter on that list, such as `node`, can run any code you can. Fix: set `"network": "full"` in `omega.agent.json`. No re-run.
- **local** (what `omega init` wrote): no network confinement mechanism on Windows. Fix: none on this host; pick another sandbox above.

<details><summary>The full line omega init wrote</summary>

Sandbox: local, network none cannot be enforced on this host (no network confinement mechanism on Windows), so its shell commands will be refused. Fix: start Docker (docker version did not answer) and re-run omega init (without --sandbox local), which then writes a docker sandbox, or opt in to full network by setting "network": "full" in omega.agent.json

</details>

## Lifecycle Workplan

- Create: ready. Spec and workflow validate without blocking first-run issues
- Connect: needs_review. Credentials, sandbox, and capability authority are reviewable
- Prove: ready. Proof receipts exist or carry reviewed disposition
- Operate: ready. Workflow/run trace receipt exists
- Learn: ready. Learning signals remain supervised or explicitly disabled
- Ship: needs_review. Development release record exists and production promotion remains gated

## The 3 Night Shift scenarios

Night Shift runs while the team sleeps. Omega agents find problems, Tirion drafts or applies the fix, and a human reviews everything in the morning. Every change is verified before it is kept.

| Scenario | Omega finds | Tirion does | Safety gate |
|---|---|---|---|
| Tech Debt Night Crew | Files with `any` types, leftover `console.log`, TODO/FIXME, oversized files | Fixes the safe issues in one file | Typecheck and tests must pass, otherwise the file is restored |
| Dependency Night Watch | Outdated and vulnerable packages, classified patch, minor or major | Safe patch and minor updates are applied | Typecheck and tests must pass, otherwise package files are rolled back. Major updates are never touched |
| Flaky Test Hunter | Tests that pass and fail across repeated runs | Fixes the root cause in the test file | The test must pass 10 runs in a row, otherwise the file is restored |

## How to run

All fix commands are a dry run by default. Add `--apply` to change files.

- `npm start` builds a combined morning report for all sources (demo data)
- `npm start -- --live --source deps` runs a source against the real repo
- `npm start -- --source techdebt --tirion` adds a Tirion review to the report
- `npm run deps:fix` / `npm run deps:fix -- --apply`
- `npm run techdebt:fix -- shift/fixtures/techdebt-demo.ts --apply`
- `npm run flaky:fix -- shift/fixtures/flaky-demo.test.ts --apply`

## Audit trail

Agent runs and Tirion delegations are logged as JSON lines to `.omega/audit/audit-events.jsonl`. Each event records the agent, the step (start, tool call, delegation, end), a timestamp, the duration, the status and any error. Logging can never break a run.

## Safety design

- Every fix is verified before it is committed and rolled back if verification fails
- Nothing is pushed automatically. A human reviews and opens the pull request
- Tirion runs with `--access workspace`, limited to the read and edit tools, on one file at a time

## Setup

- Install packages: `npm install` (Node 22 or newer)
- Set `GEMINI_API_KEY` in your terminal. Never commit it
- Set `TIRION_TRUST_WORKSPACE_PERMISSIONS=1` when running the fix commands