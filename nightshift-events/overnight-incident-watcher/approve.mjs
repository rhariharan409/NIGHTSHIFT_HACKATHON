#!/usr/bin/env node
// Morning approval: go through the drafted fixes from the latest night run.
// yes merges the fix branch into main of the run's orderapi repo; no rejects it.
// Each decision is appended to the same hash-chained audit log.
// node approve.mjs [runId]
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import * as core from "../lib/core.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const runId = process.argv[2] || fs.readFileSync(path.join(ROOT, "runs", "LATEST"), "utf8").trim();
if (!/^\d{8}-\d{6}(?:-[a-z0-9_-]{1,64})?$/i.test(runId)) throw new Error("Invalid run ID");
const RUN = path.join(ROOT, "runs", runId);
const file = path.join(RUN, "approvals.json");
if (!fs.existsSync(file)) { console.log(`No approval queue in run ${runId}.`); process.exit(0); }
const queue = core.readJson(file);
const pending = queue.filter((a) => a.status === "pending");
if (!pending.length) { console.log(`Nothing waiting for approval in run ${runId}.`); process.exit(0); }

const audit = core.createAudit(path.join(RUN, "audit.jsonl"), runId);
const git = core.gitIn(path.join(RUN, "orderapi"));
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const who = process.env.USERNAME || "reviewer";

for (const a of pending) {
  console.log(`\n=== ${a.incident}: ${a.title}`);
  if (a.verified !== true) {
    console.log("Blocked: this draft needs successful verification before approval.");
    continue;
  }
  console.log(`Verified overnight: ${a.verified ? "yes" : "NO"} · Sonar: ${a.sonar} · branch ${a.branch}`);
  if (a.summary) console.log(`Tirion: ${a.summary}`);
  console.log(`Note: ${a.note}\n--- patch ---`);
  console.log(fs.existsSync(a.patch) ? fs.readFileSync(a.patch, "utf8") : "(patch missing)");
  let answer = "";
  while (!["yes", "no", "skip"].includes(answer)) answer = (await rl.question("Approve and merge into main? (yes / no / skip): ")).trim().toLowerCase();
  if (answer === "skip") continue;
  if (answer === "yes" && !["OK", "skipped", "-"].includes(a.sonar)) {
    // SonarCloud is configured and this fix did not pass its quality gate: no merge.
    audit("human", "approval.blocked_by_sonar", { by: who, branch: a.branch, commit: a.commit, sonar_gate: a.sonar }, a.incident);
    console.log(`Not merged: the SonarCloud quality gate for this fix is ${a.sonar}. Fix it and scan again first.`);
    continue;
  }
  if (answer === "yes") {
    if (!/^INC-\d+$/.test(a.incident) || a.branch !== "incident/" + a.incident || !/^[a-f0-9]{40}$/.test(a.commit)) throw new Error("Invalid approval target");
    const tip = await git(["rev-parse", "--verify", "refs/heads/" + a.branch]);
    if (tip.code !== 0 || tip.stdout.trim() !== a.commit) throw new Error("Reviewed branch has changed");
    const m = await git(["merge", "--no-ff", "-q", "-m", `Merge ${a.branch}: approved by ${who}`, a.commit]);
    a.status = m.code === 0 ? "approved" : "merge_failed";
    audit("human", m.code === 0 ? "approval.approved" : "approval.merge_failed", { by: who, branch: a.branch, commit: a.commit, merge_output: core.clip(m.stderr || m.stdout, 400) }, a.incident);
    console.log(m.code === 0 ? "Merged." : `Merge failed: ${m.stderr}`);
  } else {
    a.status = "rejected";
    audit("human", "approval.rejected", { by: who, branch: a.branch, commit: a.commit }, a.incident);
    console.log("Rejected; the branch is kept for reference.");
  }
  a.decidedAt = core.nowIso();
  core.writeText(file, JSON.stringify(queue, null, 2));
}
rl.close();
