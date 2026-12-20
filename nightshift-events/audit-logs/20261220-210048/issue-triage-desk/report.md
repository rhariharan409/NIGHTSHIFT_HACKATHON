# Issue triage desk - run 20261220-153048-s20261220210048

- Started: 2026-12-20T15:30:48.889Z - finished: 2026-12-20T15:35:58.577Z
- Planned length: 5 min, feed clock x82.85714285714286
- Issues triaged: 9; Tirion fixes attempted: 3; Tirion cost: $0.0389
- Outcomes: fix_verified 3, labeled 2, duplicate 2, reproduced 1, not_reproduced 1
- GitHub: simulated feed, read-only (labels proposed, nothing posted)
- SonarCloud: not configured - scans skipped
- Audit log: audit.jsonl, 101 records, chain head eb533a5a444be253

| Issue | Title | Type | Labels | Duplicate of | Repro | Fix | Tirion session | Sonar |
|---|---|---|---|---|---|---|---|---|
| #101 | Prices like $19.90 show as $19.9 | bug | bug, area:format, good-first-issue, reproduced, fix-drafted | - | reproduced | verified (`fix/issue-101`) | sess_4a4965af3946ba88 | skipped |
| #102 | Removing an item from the cart removes the wrong item | bug | bug, area:cart, good-first-issue, reproduced, fix-drafted | - | reproduced | verified (`fix/issue-102`) | sess_c80645817739ea40 | skipped |
| #103 | Feature: support coupon codes | feature | enhancement, area:discount, area:cart, complex | - | - | - | - | - |
| #104 | Cart total ignores quantity | bug | bug, area:cart, good-first-issue, reproduced, fix-drafted | - | reproduced | verified (`fix/issue-104`) | sess_808f6bfcd86d539f | skipped |
| #105 | Price formatting drops trailing zero | bug | bug, area:format, good-first-issue, duplicate | #101 | - | - | - | - |
| #106 | How do I run the tests? | question | question, documentation | - | - | - | - | - |
| #107 | Discount over 100% makes the total negative | bug | bug, area:discount, reproduced | - | reproduced | - | - | - |
| #108 | applyFixed returns negative totals | bug | bug, area:discount, good-first-issue, duplicate | #107 | - | - | - | - |
| #109 | Inventory lets me reserve more than in stock when qty comes from a form | bug | bug, area:inventory, good-first-issue, cannot-reproduce | - | not_reproduced | - | - | - |
