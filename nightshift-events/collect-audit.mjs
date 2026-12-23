#!/usr/bin/env node
// Audit collector: while the desks run, copy each desk's audit log, report and
// notes into one session folder, keep a combined human-readable timeline, and
// at the end verify every hash chain and write SUMMARY.md.
// node collect-audit.mjs <sessionDir> <tag> <pidsJson>
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { eventsRoot as NS, deskDir } from "./lib/paths.mjs";

const [session, tag, pidsFile] = process.argv.slice(2);
const DESKS = ["issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk", "six-events"];
const timeline = path.join(session, "timeline.log");
// How many lines of each desk's log are already in timeline.log. Kept on disk,
// so a collector restarted after an interruption carries on without repeats.
const seenFile = path.join(session, "collector-seen.json");
const resumedCollector = fs.existsSync(seenFile);
const seen = { ...Object.fromEntries(DESKS.map((d) => [d, 0])), ...(resumedCollector ? JSON.parse(fs.readFileSync(seenFile, "utf8")) : {}) };
const saveSeen = () => { fs.writeFileSync(seenFile + ".tmp", JSON.stringify(seen)); fs.renameSync(seenFile + ".tmp", seenFile); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = { "issue-triage-desk": "TRIAGE  ", "overnight-incident-watcher": "INCIDENT", "docs-drift-fixer": "DOCS    ", "sonar-fix-desk": "SONAR   ", "six-events": "SIX-EVT " };

function runDir(desk) {
  const runs = path.join(deskDir(desk), "runs");
  if (!fs.existsSync(runs)) return null;
  // desks: <time>-<tag>; six-events: <mode>-<tag>-<sources>-<reviewer>
  const hit = fs.readdirSync(runs).filter((d) => d.endsWith(`-${tag}`) || d.includes(`-${tag}-`)).sort().at(-1);
  return hit ? path.join(runs, hit) : null;
}

function describe(r) {
  const d = r.data ?? {};
  const bits = [];
  for (const k of ["model", "status", "outcome", "title", "label", "verified", "duplicate_of", "labels", "reason", "branch", "session_id", "cost_usd", "elapsed_min", "remaining_min", "errors", "signatures", "findings", "completed_sources", "interrupted", "review"]) {
    if (d[k] !== undefined && d[k] !== null) bits.push(`${k}=${Array.isArray(d[k]) ? d[k].join(",") : typeof d[k] === "object" ? JSON.stringify(d[k]) : d[k]}`);
  }
  if (d.output) bits.push(`output=${JSON.stringify(d.output).slice(0, 160)}`);
  return bits.join(" ").slice(0, 400);
}

function sync() {
  for (const desk of DESKS) {
    const dir = runDir(desk);
    if (!dir) continue;
    const out = path.join(session, desk);
    fs.mkdirSync(out, { recursive: true });
    // A file being written right now can be locked on Windows: skip it this
    // round (the next sync, 5 s later, gets it) rather than crash or block a desk.
    for (const f of ["audit.jsonl", "report.md", "state.json", "approvals.json", "result.json"]) {
      const p = path.join(dir, f);
      try { if (fs.existsSync(p)) fs.copyFileSync(p, path.join(out, f)); } catch {}
    }
    try { if (fs.existsSync(path.join(dir, "notes"))) fs.cpSync(path.join(dir, "notes"), path.join(out, "notes"), { recursive: true }); } catch {}
    fs.writeFileSync(path.join(out, "RUN_FOLDER.txt"), dir + "\n");
    const p = path.join(dir, "audit.jsonl");
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, "utf8").split("\n").filter(Boolean);
    // A desk that dropped a torn last line on restart has fewer lines than we saw.
    if (lines.length < seen[desk]) seen[desk] = lines.length;
    const fresh = [];
    for (const l of lines.slice(seen[desk])) { try { fresh.push(JSON.parse(l)); } catch { break; } } // stop at a line still being written
    seen[desk] += fresh.length;
    if (fresh.length) {
      fs.appendFileSync(timeline, fresh.map((r) =>
        `${r.ts.slice(11, 19)}  ${short[desk]}  ${r.actor.padEnd(18)} ${r.event.padEnd(24)} ${r.ref ? `[${r.ref}] ` : ""}${describe(r)}`).join("\n") + "\n");
      saveSeen();
    }
  }
}

function verify(file) {
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  if (!lines.length) return { intact: false, records: 0, brokenAt: 1 };
  let prev = "GENESIS";
  for (const [i, line] of lines.entries()) {
    const { hash, ...rec } = JSON.parse(line);
    if (rec.prev !== prev || hash !== crypto.createHash("sha256").update(JSON.stringify(rec)).digest("hex") || rec.seq !== i + 1) return { intact: false, records: lines.length, brokenAt: i + 1 };
    prev = hash;
  }
  return { intact: true, records: lines.length, head: prev, first: JSON.parse(lines[0]).ts, last: JSON.parse(lines.at(-1)).ts, lastEvent: JSON.parse(lines.at(-1)).event };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

fs.mkdirSync(session, { recursive: true });
fs.appendFileSync(timeline, resumedCollector
  ? `# ${new Date().toISOString()} collector RESUMED after an interruption; carrying on from where it stopped\n`
  : `# Night shift audit timeline, session ${tag}. Desks: ${DESKS.join(", ")}\n`);
// pids.json is re-read every round: the supervisor rewrites it when it
// restarts a desk. Wait for two quiet rounds so a restart in progress is not
// taken for the end of the session.
const readPids = () => { try { return JSON.parse(fs.readFileSync(pidsFile, "utf8")); } catch { return {}; } };
for (let quiet = 0; quiet < 2; ) {
  sync();
  quiet = Object.values(readPids()).some(alive) ? 0 : quiet + 1;
  await sleep(5000);
}
sync();

const rows = [];
let cost = 0;
for (const desk of DESKS) {
  const f = path.join(session, desk, "audit.jsonl");
  if (!fs.existsSync(f)) { rows.push(`| ${desk} | no audit log | - | - | - |`); continue; }
  const v = verify(f);
  const res = fs.existsSync(path.join(session, desk, "result.json")) ? JSON.parse(fs.readFileSync(path.join(session, desk, "result.json"), "utf8")) : null;
  const recs = fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const tirionUsd = recs.filter((r) => r.event === "tirion.result" || r.event === "tirion.attempt_failed").reduce((s, r) => s + (r.data.cost_usd ?? 0), 0);
  cost += tirionUsd;
  const omegaOk = recs.filter((r) => r.event === "omega.result").length, omegaFail = recs.filter((r) => r.event === "omega.gave_up").length;
  const minutes = v.first && v.last ? ((Date.parse(v.last) - Date.parse(v.first)) / 60000).toFixed(1) : "unknown";
  const errors = recs.filter(r => ["item.error", "desk.crashed"].includes(r.event)).length;
  const resumes = recs.filter((r) => r.event === "desk.resumed").length;
  const benched = [...new Set(recs.filter((r) => r.event === "model.benched").map((r) => `${r.data.model} (${r.data.reason})`))];
  rows.push(`| ${desk} | ${v.intact ? "INTACT" : `BROKEN at ${v.brokenAt}`} | ${v.records} | ${v.first ?? "-"} -> ${v.last ?? "-"} (${v.lastEvent ?? "-"}) | Elapsed ${minutes} min; item/crash errors ${errors}; Omega ok ${omegaOk}, gave up ${omegaFail}; Tirion $${tirionUsd.toFixed(4)}; ${res ? JSON.stringify(res) : "no result.json"}${benched.length ? `; quota: ${benched.join(", ")}` : ""}${resumes ? `; resumed after interruption ${resumes}x` : ""} |`);
}
const supLog = path.join(session, "supervisor", "audit.jsonl");
if (fs.existsSync(supLog)) {
  const v = verify(supLog);
  const recs = fs.readFileSync(supLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const n = (e) => recs.filter((r) => r.event === e).length;
  rows.push(`| supervisor | ${v.intact ? "INTACT" : `BROKEN at ${v.brokenAt}`} | ${v.records} | ${v.first ?? "-"} -> ${v.last ?? "-"} | auto-restarts ${n("desk.auto_restarted")}, key switches ${n("key.rotated")}, empty key pool ${n("key.pool_empty")} |`);
}
fs.writeFileSync(path.join(session, "SUMMARY.md"), [
  `# Night shift session ${tag}`, ``, `Finished: ${new Date().toISOString()}`, `Tirion spend (estimated): $${cost.toFixed(4)}`, ``,
  `| Desk | Audit chain | Records | Window | Outcome |`, `|---|---|---|---|---|`, ...rows, ``,
  `Each desk folder holds its audit.jsonl (hash-chained), report.md, state.json and, for the incident watcher, notes/ and approvals.json.`,
  `timeline.log is every desk's events in one stream.`, ``,
].join("\n"));
fs.appendFileSync(timeline, `# Session finished ${new Date().toISOString()} - see SUMMARY.md\n`);
