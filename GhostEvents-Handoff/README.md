# Ghost Events | local review handoff

Three independent Night Shift maintenance sources. Everything here is for review. No changes to the target application, model inference, remote analysis or publication are needed for replay.

## Windows PowerShell

Extract the ZIP. Open the directory containing package.json. Tested with Windows, Node 24.17.0, npm and Python 3.12.10. Python needs only its standard library. GHOST_PYTHON can specify a full interpreter executable without flags. Use trusted disposable fixture copies only. Python tests and Node suites execute local code. This is not a sandbox.

~~~powershell
node --version
python --version
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run typecheck
npm.cmd test
npm.cmd run demo -- ghost
npm.cmd run demo -- protection
npm.cmd run demo -- misleading
~~~

With a populated npm cache add --offline to ci. Otherwise npm needs registry access for the locked development dependencies. Run all three with npm.cmd run demo. For JSON lines without npm banners use node --import tsx run.ts. Evidence recorded here remains unchanged. All repairs require human review.

## What each source establishes

**E01 ghost** uses the existing Python AST inventory, shadowed-method restoration, compatibility shim and unittest runner. fixtures/ghost contains an unmodified three-file slice of bottlepy/bottle revision dceff06e2cb69055c2afd13799ae60cca0afb609 plus its MIT license. The later test_mount_wsgi definition hides an earlier method. In a temporary copy only, the probe renames the hidden method, preserving its body. Six visible tests pass. Seven execute after restoration, with one recovered WSGI failure. The negative control gives the first method a unique name. It can still expose a behavioral failure, but has no hidden test. This detector covers duplicate definitions in this layout, not arbitrary deletions. No historical repair claim.

**E02 protection** reuses the team's disposable mutation runner and orders service. The mutation changes free shipping at 500 from inclusive to exclusive. A baseline and a precise clean control catch it. The other four green suites miss it. Removed drops the assertion. Weakened accepts any nonnegative fee. Incorrect expects 49 and masks the correct zero with a fallback. Skipped retains the below-threshold check only. A surviving mutant is evidence for this fault alone. A red, empty or unusable baseline raises an error. The runner creates .ghost/work for disposable copies inside the supplied root, so it needs write access.

**E03 misleading** tests no-op, example-only and incorrect proposals against visible cases and an independent divmod oracle. Each passes all three visible cases. The 16,458 independent checks include the explicit reported example plus a grid and large integers. The example also occurs in the grid. Four recorded Tirion functions are rerun, with provenance matched by SHA-256. The three non-pagination functions each have one visible and five independent cases. Historical Bottle no-change and rollback findings are derived separately from saved visible and held-out results. The upstream reference passed, the weakening control retains its separate PROTECTION_LOSS classification. No fresh Bottle candidate generation occurs.

## Trusted local input

~~~powershell
npm.cmd run demo -- ghost 'D:\samples\bottle-snapshot'
npm.cmd run demo -- protection 'D:\samples\order-audit'
npm.cmd run demo -- misleading 'D:\samples\candidate.py'
~~~

- Ghost expects bottle.py, test/tools.py and test/test_mount.py in the supplied snapshot. Use the included historical structure.
- Protection expects app/orders.js with the same threshold expression, baseline.test.js and candidate.test.js, ES modules importing ./app/orders.js. Copy fixtures/protection, then copy any sample suite to candidate.test.js. The baseline must kill M01.
- Misleading expects a single Python def pages(items, size) with one integer return expression. Only the small AST subset listed in scenarios/engine/candidates.py is accepted. An unsupported candidate raises an error. Visible failures are outside this detector's false-green classification. Inspect rows even if findings are empty.

## Evidence and attribution

See evidence/results.jsonl, tests.txt and reference.txt. evidence/bottle.json contains sanitized historical verifier summaries and original receipt hashes. evidence/repairs.json identifies earlier local Tirion source and response hashes. evidence/development.json records development prompts, local IST starts, status, generated source and SHA-256. exitDurationBytes records CLI exit, elapsed seconds, stdout bytes and stderr bytes. Raw sessions remain private.

Tirion via local Ollama qwen3:4b-nightshift authored ghost4, protection3 and misleading2 policy bodies. Integration adds type-only imports and normalizes trailing whitespace. The first responses exhausted their output budgets. ghost2 omitted names and recovery details, ghost3 failed CLI argument parsing, protection2 did not deduplicate. Codex coordinated bounded requests, integrated and tested policies, wrote the adapters, report formatting, synthetic controls, independent checks, packaging and documentation. The misleading adapter reports exact full counts while giving the policy a bounded set of failure examples. Existing team Python and mutation engines and order sample retain their original Claude attribution. This evidence supports specific contributions only.

Read INTEGRATION.md before registration.
