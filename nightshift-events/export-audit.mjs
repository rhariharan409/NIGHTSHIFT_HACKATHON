#!/usr/bin/env node
// Build the submission package for one night-shift session:
//   node export-audit.mjs <stamp or sessionDir>   -> audit-logs/nightshift-audit-<stamp>.zip
// The zip holds the whole session folder (every desk's hash-chained
// audit.jsonl, the combined timeline, SUMMARY.md, the supervisor's log, reports,
// notes, console logs) plus three files made here:
//   VERIFY.txt       a fresh check of every hash chain, record by record
//   MANIFEST.sha256  the SHA-256 of every file in the package
//   README.txt       what each file is, for the evaluator
// Nothing secret is in a session folder: keys are never logged.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { sessionFromArgs, logsDir, tarExe } from "./lib/paths.mjs";

const { stamp, dir: session } = sessionFromArgs();
if (!fs.existsSync(path.join(session, "session.json")) && !fs.existsSync(path.join(session, "timeline.log"))) {
  console.error("Not a session folder: " + stamp); process.exit(2);
}
const out = path.join(logsDir, `nightshift-audit-${stamp}.zip`);
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function verify(file) {
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  let prev = "GENESIS";
  for (const [i, line] of lines.entries()) {
    let r;
    try { r = JSON.parse(line); } catch { return { intact: false, records: lines.length, brokenAt: i + 1, why: "not JSON" }; }
    const { hash, ...rec } = r;
    if (rec.prev !== prev) return { intact: false, records: lines.length, brokenAt: i + 1, why: "prev does not match the record before" };
    if (hash !== sha(JSON.stringify(rec))) return { intact: false, records: lines.length, brokenAt: i + 1, why: "hash does not match the record" };
    if (rec.seq !== i + 1) return { intact: false, records: lines.length, brokenAt: i + 1, why: "sequence gap" };
    prev = hash;
  }
  const first = lines.length ? JSON.parse(lines[0]) : null, last = lines.length ? JSON.parse(lines.at(-1)) : null;
  const events = lines.map((l) => JSON.parse(l).event);
  const count = (e) => events.filter((x) => x === e).length;
  return { intact: true, records: lines.length, head: prev, first: first?.ts, last: last?.ts, lastEvent: last?.event,
    resumed: count("desk.resumed"), repaired: count("audit.repaired"), autoRestarted: count("desk.auto_restarted"), keyRotated: count("key.rotated") };
}

// 1. Stage a copy (the live folder may still be written to).
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "ns-export-"));
const root = path.join(stage, `nightshift-audit-${stamp}`);
fs.cpSync(session, root, { recursive: true, filter: (src) => !/\.tmp(-\d+)?$/.test(src) });

// 2. Verify every audit log.
const logs = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : e.name === "audit.jsonl" && logs.push(p); } })(root);
const rows = logs.sort((a, b) => a.localeCompare(b)).map((f) => ({ file: path.relative(root, f).replaceAll("\\", "/"), ...verify(f) }));
const allOk = rows.length > 0 && rows.every((r) => r.intact);
const meta = fs.existsSync(path.join(root, "session.json")) ? JSON.parse(fs.readFileSync(path.join(root, "session.json"), "utf8").replace(/^\uFEFF/, "")) : {};
fs.writeFileSync(path.join(root, "VERIFY.txt"), [
  `Night shift session ${stamp}${meta.minutes ? ` (${meta.minutes}-minute window)` : ""}`,
  `Verified: ${new Date().toISOString()}`,
  `Result: ${allOk ? "ALL AUDIT CHAINS INTACT" : "PROBLEM FOUND - see below"}`, "",
  "Each audit.jsonl record holds the SHA-256 of the record before it (prev) and of itself (hash).",
  "A changed, removed or reordered record breaks the chain at that point.", "",
  ...rows.map((r) => r.intact
    ? `INTACT  ${r.file}\n        ${r.records} records, ${r.first} -> ${r.last}, last event ${r.lastEvent}\n        chain head ${r.head}\n        resumed after interruption: ${r.resumed}, torn lines repaired: ${r.repaired}${r.autoRestarted ? `, auto-restarts: ${r.autoRestarted}` : ""}${r.keyRotated ? `, key switches: ${r.keyRotated}` : ""}`
    : `BROKEN  ${r.file}\n        at record ${r.brokenAt}: ${r.why}`),
  "",
].join("\n"));

fs.writeFileSync(path.join(root, "README.txt"), [
  `Night shift audit package - session ${stamp}`, "",
  "SUMMARY.md                 outcome per desk and chain status (written by the collector at the end)",
  "VERIFY.txt                 fresh verification of every hash chain in this package",
  "MANIFEST.sha256            SHA-256 of every file here (check with: sha256sum -c MANIFEST.sha256)",
  "MORNING-REPORT.md          the handover: what the night did, what needs you, what went wrong",
  "TOOL-USAGE.md              how Omega and Tirion were used: calls, roles, models, sessions, verified outcomes",
  "tirion-sessions/*.html     redacted export of every Tirion session (open in a browser)",
  "timeline.log               every desk's events in one time-ordered stream",
  "<desk>/audit.jsonl         the desk's hash-chained audit log (the evidence)",
  "<desk>/report.md           the desk's own report; state.json its saved progress",
  "supervisor/audit.jsonl     restarts, Gemini key switches and keep-awake, also hash-chained",
  "*.console.log              raw console output of each process (resume-N / auto-N = after a restart)",
  "pull-plug.log              when the pull-the-plug test killed the session, if it was run", "",
  "Desks: issue-triage-desk, overnight-incident-watcher, docs-drift-fixer, sonar-fix-desk (Omega + Tirion),",
  "six-events (alerts, drift, prs, techdebt, deps, flaky: Omega collects, Tirion reviews).", "",
].join("\n"));

// 3. Manifest of everything, then zip.
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } })(root);
fs.writeFileSync(path.join(root, "MANIFEST.sha256"), files.sort((a, b) => a.localeCompare(b)).map((f) => `${sha(fs.readFileSync(f))}  ${path.relative(root, f).replaceAll("\\", "/")}`).join("\n") + "\n");
if (fs.existsSync(out)) fs.rmSync(out);
const tar = process.platform === "win32" ? tarExe : "/usr/bin/tar";
const z = spawnSync(tar, ["-a", "-c", "-f", out, "-C", stage, path.basename(root)], { encoding: "utf8" });
fs.rmSync(stage, { recursive: true, force: true });
if (z.status !== 0) { console.error("zip failed: " + (z.stderr || z.error)); process.exit(1); }
console.log(`${allOk ? "OK" : "WARNING"}: ${rows.length} audit logs ${allOk ? "intact" : "checked, problem found"}; ${files.length + 1} files -> ${out}`);
process.exit(allOk ? 0 : 3);
