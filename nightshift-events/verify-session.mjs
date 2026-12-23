#!/usr/bin/env node
// Check every hash chain of a session right now, straight from the desks' run
// folders (no copy lag), and say what each desk was doing / has resumed.
//   node verify-session.mjs [stamp]      (default: audit-logs\CURRENT)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { deskDir, sessionFromArgs } from "./lib/paths.mjs";

const NS = path.dirname(fileURLToPath(import.meta.url));
const { stamp, dir: session } = sessionFromArgs();
const meta = JSON.parse(fs.readFileSync(path.join(session, "session.json"), "utf8").replace(/^\uFEFF/, ""));
const DESKS = ["issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk", "six-events"];
const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, m: (s) => `\x1b[35m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m` };

function runDir(desk) {
  const runs = path.join(deskDir(desk), "runs");
  if (!fs.existsSync(runs)) return null;
  const hit = fs.readdirSync(runs).filter((d) => d.endsWith(`-${meta.tag}`) || d.includes(`-${meta.tag}-`)).sort().at(-1);
  return hit ? path.join(runs, hit) : null;
}

console.log(`Session ${stamp} (${meta.minutes}-minute window)\n`);
let allOk = true;
// Prefer the live run folder; in a fresh clone (or another machine) fall back to
// the copy the collector kept in the session folder.
const files = DESKS.map((d) => [d, runDir(d) ? path.join(runDir(d), "audit.jsonl") : path.join(session, d, "audit.jsonl")]);
files.push(["supervisor", path.join(session, "supervisor", "audit.jsonl")]);
for (const [desk, f] of files) {
  if (!f || !fs.existsSync(f)) { console.log(`${desk.padEnd(28)} ${c.d("no audit log yet")}`); continue; }
  const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
  let prev = "GENESIS", broken = null;
  const recs = [];
  for (const [i, l] of lines.entries()) {
    let r; try { r = JSON.parse(l); } catch { if (i === lines.length - 1) break; broken = i + 1; break; } // a last line still being written is not a break
    const { hash, ...rec } = r;
    if (rec.prev !== prev || rec.seq !== i + 1 || hash !== crypto.createHash("sha256").update(JSON.stringify(rec)).digest("hex")) { broken = i + 1; break; }
    prev = hash; recs.push(r);
  }
  if (broken) allOk = false;
  const n = (e) => recs.filter((r) => r.event === e).length;
  const resumed = recs.filter((r) => r.event === "desk.resumed");
  console.log(`${desk.padEnd(28)} ${broken ? c.r(`BROKEN at record ${broken}`) : c.g("chain INTACT")}  ${recs.length} records, last: ${recs.at(-1)?.event ?? "-"}`);
  for (const r of resumed) console.log(`${"".padEnd(28)} ${c.m(`resumed at ${new Date(r.ts).toLocaleTimeString()}: was doing ${r.data.interrupted ?? "nothing (between items)"}${r.data.completed_sources ? `, already done: ${r.data.completed_sources.join(", ") || "none"}` : r.data.done ? `, already done: ${r.data.done.join(", ") || "none"}` : ""}`)}`);
  if (n("audit.repaired")) console.log(`${"".padEnd(28)} ${c.y(`torn last line dropped and recorded: ${n("audit.repaired")}x`)}`);
  if (desk === "supervisor" && (n("desk.auto_restarted") || n("key.rotated"))) console.log(`${"".padEnd(28)} auto-restarts ${n("desk.auto_restarted")}, key switches ${n("key.rotated")}`);
}
console.log(`\n${allOk ? c.g("All audit chains intact.") : c.r("A chain is broken - see above.")}`);
process.exit(allOk ? 0 : 1);
