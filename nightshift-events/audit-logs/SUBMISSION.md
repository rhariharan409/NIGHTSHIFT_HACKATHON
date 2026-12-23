# Six-hour submission run: session 20261223-104723

- **Window:** 23 Dec 2026, 10:47 am to 4:47 pm IST (360 minutes), all 9 events: three Omega + Tirion desks and the six-source shift.
- **Folder:** [`20261223-104723/`](20261223-104723/) holds the raw logs. The same files are in [`nightshift-audit-20261223-104723.zip`](nightshift-audit-20261223-104723.zip), the copy uploaded to the portal.
- **Start here:** `MORNING-REPORT.md` (what happened, including what went wrong), `SUMMARY.md`, `TOOL-USAGE.md` (Omega and Tirion usage) and `VERIFY.txt`.
- **Pull-the-plug:** two tests during the run (10:48 am and 3:52 pm, see `pull-plug.log`). Each desk resumed from its checkpoint and kept the original end time.

Every desk's `audit.jsonl` is hash-chained: each record holds the SHA-256 of the one before it, so editing or deleting any line breaks the chain. To check it yourself:

```
cd nightshift-events
node verify-session.mjs 20261223-104723
```
