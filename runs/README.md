# Run logs

Two unattended sessions from 23 Dec 2026, during the hackathon. These are byte-for-byte copies of the session folders in [`nightshift-events/audit-logs/`](../nightshift-events/audit-logs/), where the scripts write them. Timestamps in the logs are UTC (IST = UTC + 5:30).

| Session | Window (IST) | Length | What ran | Start here |
|---|---|---|---|---|
| [`20261223-104723/`](20261223-104723/) | 10:47 am - 4:47 pm | **6 h** (the required run) | 9 events: 3 Omega + Tirion desks and the six-source shift. Pull-the-plug tests at 10:48 am and 3:52 pm | [`timeline.log`](20261223-104723/timeline.log), [`MORNING-REPORT.md`](20261223-104723/MORNING-REPORT.md) |
| [`20261223-182421/`](20261223-182421/) | 6:24 pm - 7:54 pm | 1 h 30 min | 10 events, with the **SonarQube fix desk** on this repository. It merged pull requests #18-#25, each only after SonarQube's gate passed | [`timeline.log`](20261223-182421/timeline.log), [`MORNING-REPORT.md`](20261223-182421/MORNING-REPORT.md) |

Altogether that is 7 h 30 min of unattended work in two separate sessions, with a break between them.

- Each session folder holds every desk's hash-chained `audit.jsonl`, the combined `timeline.log`, `SUMMARY.md`, `MORNING-REPORT.md`, `TOOL-USAGE.md`, the exported Tirion sessions and `VERIFY.txt`.
- Each zip, `nightshift-audit-<session>.zip`, holds the same files as its session folder.
- In every `audit.jsonl`, each record stores the SHA-256 of the record before it, so editing or removing any line breaks the chain. To check it: `cd nightshift-events` then `node verify-session.mjs 20261223-104723`, and the same for `20261223-182421`.
