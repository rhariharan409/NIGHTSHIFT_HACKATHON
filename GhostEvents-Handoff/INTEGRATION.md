# Registration for human review

Reference https://github.com/rhariharan409/NIGHTSHIFT_HACKATHON at 601b9f029b59999e8005167a4c001889214314fe. Reference checkout unchanged. The registration.patch is a suggested diff only. Review it before integrating into a disposable team copy.

1. Copy scenarios/, fixtures/ and evidence/ together under shift/events/. Keep the engine folder, JSON receipts, Python files and Bottle LICENSE. Do not replace the team's existing shift/scenarios. Source-relative paths require these assets beside the TypeScript sources, including in any future distribution. The reference already uses tsx and TypeScript. Run with Node 24 and Python 3.12. For independent integration take the named module, matching Policy, common.ts and matching resources. Ghost uses the Python probe, runner, shim and reproduce.py. Protection uses runner.ts and json-reporter.mjs. Misleading uses candidates.py and evidence/{repairs,bottle}.json.
2. At the reference root check git apply --check PATH/registration.patch. Review and merge only the intended hunks. The patch extends Source in shift/sources.ts, imports each module and returns its findings from detect(source, live). It adds three instructions to shift/agents.ts, three identifiers to shift/run.ts and descriptive fixture metadata to shift/demo.json. Standalone demo.json paths are relative to this package. The patch prefixes them with events/ for the shift directory. The adapters resolve fixture paths from import.meta.url. JSON entries are descriptive, never precomputed findings.
3. Each named export ghost, protection or misleading accepts (live=false, path?:string) and returns Finding[] with string title, evidence, action and key. These are structurally compatible with shift/detect.ts. For live=true supply the local path explicitly or set SHIFT_GHOST, SHIFT_PROTECTION or SHIFT_MISLEADING respectively. Missing paths fail closed. Run on trusted fixture copies. Do not route private evidence to hosted agents.
4. In the disposable copy, run npm.cmd run typecheck and npm.cmd test. To check only collection with no central worker, use the following from the root.

~~~powershell
node --import tsx --input-type=module -e "import {detect} from './shift/sources.ts'; for(const k of ['ghost','protection','misleading']) console.log(k,(await detect(k,false)).length)"
~~~

The reference-copy check assigned actual dispatch results to Finding[] from shift/detect.ts and asserted counts 1, 4 and 5. See evidence/reference.txt. No hosted drafting, scheduling or publication was exercised. The optional raw rows returned by inspectGhost, inspectProtection and inspectMisleading are available for evidence review.
