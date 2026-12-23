# Issue triage desk - run 20261223-051724-s20261223104723

- Started: 2026-12-23T05:17:24.234Z - finished: 2026-12-23T11:17:26.461Z
- Planned length: 360 min, feed clock x1
- Issues triaged: 14; Tirion fixes attempted: 3; Tirion cost: $0.0373
- Outcomes: fix_verified 3, labeled 4, label_failed 2, not_reproduced 3, duplicate 2
- GitHub: simulated feed, read-only (labels proposed, nothing posted)
- SonarCloud: not configured - scans skipped
- Audit log: audit.jsonl, 219 records, chain head 51ab401b66c2dcf3

| Issue | Title | Type | Labels | Duplicate of | Repro | Fix | Tirion session | Sonar |
|---|---|---|---|---|---|---|---|---|
| #101 | Prices like $19.90 show as $19.9 | bug | bug, area:format, good-first-issue, reproduced, fix-drafted | - | reproduced | verified (`fix/issue-101`) | sess_423021db5aa44b93 | skipped |
| #102 | Removing an item from the cart removes the wrong item | bug | bug, area:cart, good-first-issue, reproduced, fix-drafted | - | reproduced | verified (`fix/issue-102`) | sess_4832d0a6b143691e | skipped |
| #103 | Feature: support coupon codes | feature | enhancement, area:discount, complex | - | - | - | - | - |
| #104 | Cart total ignores quantity | bug | bug, area:cart, good-first-issue, reproduced, fix-drafted | - | reproduced | verified (`fix/issue-104`) | sess_140b92104ff67431 | skipped |
| #105 | Price formatting drops trailing zero | - | needs-triage | - | - | - | - | - |
| #106 | How do I run the tests? | question | question, documentation | - | - | - | - | - |
| #107 | Discount over 100% makes the total negative | - | needs-triage | - | - | - | - | - |
| #108 | applyFixed returns negative totals | bug | bug, area:discount, good-first-issue, cannot-reproduce | - | not_reproduced | - | - | - |
| #109 | Inventory lets me reserve more than in stock when qty comes from a form | bug | bug, area:inventory, good-first-issue, cannot-reproduce | - | not_reproduced | - | - | - |
| #110 | Wrong product deleted when I remove from cart | bug | bug, area:cart, good-first-issue, duplicate | #102 | - | - | - | - |
| #111 | Typo in README: 'dependancies' | docs | documentation, good-first-issue | - | - | - | - | - |
| #112 | Support multiple currencies with locale-aware rounding | feature | enhancement, area:format, area:discount, area:cart, complex | - | - | - | - | - |
| #113 | Removing a missing item crashes | bug | bug, area:cart, good-first-issue, cannot-reproduce | - | not_reproduced | - | - | - |
| #114 | Total is wrong for multiple units | bug | bug, area:cart, good-first-issue, duplicate | #104 | - | - | - | - |
