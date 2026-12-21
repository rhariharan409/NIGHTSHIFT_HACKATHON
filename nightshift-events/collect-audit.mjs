#!/usr/bin/env node
// Audit collector: while the desks run, copy each desk's audit log, report and
// notes into one session folder, keep a combined human-readable timeline, and
// at the end verify every hash chain and write SUMMARY.md.
// node collect-audit.mjs <sessionDir> <tag> <pidsJson>
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { eventsRoot as NS } from "./lib/paths.mjs";

const [session, tag, pidsFile] = process.argv.slice(2);
const DESKS = ["issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer"];
const timeline = path.join(session, "timeline.log");
const seen = Object.fromEntries(DESKS.map((d) => [d, 0]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = { "issue-triage-desk": "TRIAGE  ", "overnight-incident-watcher": "INCIDENT", "docs-drift-fixer": "DOCS    " };

function runDir(desk) {
  const runs = path.join(NS, desk, "runs");
  if (!fs.existsSync(runs)) return null;
  const hit = fs.readdirSync(runs).filter((d) => d.endsWith(`-${tag}`)).sort().at(-1);
  return hit ? path.join(runs, hit) : null;
}

function describe(r) {
  const d = r.data ?? {};
  const bits = [];
  for (const k of ["model", "status", "outcome", "title", "label", "verified", "duplicate_of", "labels", "reason", "branch", "session_id", "cost_usd", "elapsed_min", "remaining_min", "errors", "signatures"]) {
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
    for (const f of ["audit.jsonl", "report.md", "state.json", "approvals.json", "result.json"]) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) fs.copyFileSync(p, path.join(out, f));
    }
    if (fs.existsSync(path.join(dir, "notes"))) fs.cpSync(path.join(dir, "notes"), path.join(out, "notes"), { recursive: true });
    fs.writeFileSync(path.join(out, "RUN_FOLDER.txt"), dir + "\n");
    const p = path.join(dir, "audit.jsonl");
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, "utf8").split("\n").filter(Boolean);
    if (lines.length) {
      try { JSON.parse(lines.at(-1)); } catch { lines.pop(); } // Retry a partial record on the next poll.
    }
    const fresh = lines.slice(seen[desk]);
    seen[desk] = lines.length;
    if (fresh.length) fs.appendFileSync(timeline, fresh.map((l) => {
      const r = JSON.parse(l);
      return `${r.ts.slice(11, 19)}  ${short[desk]}  ${r.actor.padEnd(18)} ${r.event.padEnd(24)} ${r.ref ? `[${r.ref}] ` : ""}${describe(r)}`;
    }).join("\n") + "\n");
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
fs.appendFileSync(timeline, `# Night shift audit timeline, session ${tag}. Desks: ${DESKS.join(", ")}\n`);
const pids = JSON.parse(fs.readFileSync(pidsFile, "utf8"));
while (Object.values(pids).some(alive)) { sync(); await sleep(5000); }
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
  const benched = [...new Set(recs.filter((r) => r.event === "model.benched").map((r) => `${r.data.model} (${r.data.reason})`))];
  rows.push(`| ${desk} | ${v.intact ? "INTACT" : `BROKEN at ${v.brokenAt}`} | ${v.records} | ${v.first ?? "-"} -> ${v.last ?? "-"} (${v.lastEvent ?? "-"}) | Elapsed ${minutes} min; item/crash errors ${errors}; Omega ok ${omegaOk}, gave up ${omegaFail}; Tirion $${tirionUsd.toFixed(4)}; ${res ? JSON.stringify(res) : "no result.json"}${benched.length ? `; quota: ${benched.join(", ")}` : ""} |`);
}
fs.writeFileSync(path.join(session, "SUMMARY.md"), [
  `# Night shift session ${tag}`, ``, `Finished: ${new Date().toISOString()}`, `Tirion spend (estimated): $${cost.toFixed(4)}`, ``,
  `| Desk | Audit chain | Records | Window | Outcome |`, `|---|---|---|---|---|`, ...rows, ``,
  `Each desk folder holds its audit.jsonl (hash-chained), report.md, state.json and, for the incident watcher, notes/ and approvals.json.`,
  `timeline.log is every desk's events in one stream.`, ``,
].join("\n"));
fs.appendFileSync(timeline, `# Session finished ${new Date().toISOString()} - see SUMMARY.md\n`);
