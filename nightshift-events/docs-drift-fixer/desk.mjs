#!/usr/bin/env node
// Docs drift fixer: after each merge an Omega agent compares the code with the
// docs; Tirion rewrites the docs wherever they no longer match. A deterministic
// doc check (examples run, exports vs sections) verifies every update.
//
// node desk.mjs [--minutes 360] [--scale 1] [--fit-feed] [--max-items N] [--exit-when-idle]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../lib/core.mjs";
import { docCheck } from "./doccheck.mjs";

const { readJson, writeText, sha256, nowIso, clip } = core;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = core.deskConfig(path.join(ROOT, "config.json"));
const args = core.commonArgs(config);
const { runId, RUN, ARTIFACTS, OMEGA_WORK, resumed } = core.createRun(ROOT, args.kind, { resume: args.resume });
const SANDBOX = path.join(RUN, "mathkit");
const git = core.gitIn(SANDBOX);
const sonar = core.sonarSettings(config);
const audit = core.createAudit(path.join(RUN, "audit.jsonl"), runId);
const pool = core.createModelPool(audit, path.join(RUN, "model-bench.json"));
const state = { desk: "docs-drift-fixer", runId, startedAt: nowIso(), merges: {}, fixesUsed: 0, costUsdMicros: 0, mainHead: null, loop: {} };
if (resumed) core.loadState(RUN, state);
const saveState = () => writeText(path.join(RUN, "state.json"), JSON.stringify(state, null, 2));
const read = (f) => fs.readFileSync(path.join(SANDBOX, f), "utf8");
const docsBundle = () => ["README.md", "docs/API.md"].map((f) => `--- ${f} ---\n${read(f)}`).join("\n");

function fixPrompt(pr, findings, problems) {
  return [
    `Pull request ${pr.id} ("${pr.title}") was just merged into this repository (mathkit, a JavaScript ES-module library), and the docs no longer match the code.`, ``,
    `Docs problems found:`,
    ...findings.map((f) => `- ${f.file} / ${f.section}: ${f.problem} -> ${f.fix}`),
    ...problems.map((p) => `- [check] ${p.kind}: ${p.name ?? p.example ?? p.detail ?? ""} ${p.error ? `(${p.error})` : ""}`), ``,
    `Rules:`,
    `- Edit only README.md and files in docs/. Never change src/ or test/.`,
    `- docs/API.md must have one "### name" section per exported function in src/index.js, and none for functions that no longer exist.`,
    `- Code examples are \`\`\`js blocks: import names from "mathkit", and write results as \`expression // => value\` with the value the code really returns.`,
    `- Keep the existing style and keep the changes minimal.`,
    `- Do not run git, do not commit, and do not use the network.`,
    `Finish with a two-sentence summary of the docs you updated.`,
  ].join("\n");
}

async function onMerge(pr, { deadline }) {
  const ref = pr.id, dir = path.join(ARTIFACTS, pr.id);
  const rec = (state.merges[pr.id] = { id: pr.id, title: pr.title, status: "merging" });
  // 1. Simulated merge: feature branch with the PR's files, merged --no-ff into main.
  await git(["checkout", "-q", "-B", `feature/${pr.id}`, "main"]);
  fs.cpSync(path.join(ROOT, "feed", "merges", pr.dir), SANDBOX, { recursive: true });
  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", `${pr.title} (${pr.id})`, `--author=${pr.author} <${pr.author}@example.invalid>`]);
  await git(["checkout", "-q", "main"]);
  const m = await git(["merge", "--no-ff", "-q", "-m", `Merge ${pr.id}: ${pr.title}`, `feature/${pr.id}`]);
  const diff = (await git(["diff", "HEAD^1", "HEAD"])).stdout;
  rec.mergeCommit = (await git(["rev-parse", "HEAD"])).stdout.trim();
  writeText(path.join(dir, "merge.diff"), diff);
  audit("git(sim)", "git.merged", { title: pr.title, author: pr.author, commit: rec.mergeCommit, exit_code: m.code, diff_sha256: sha256(diff), diff_lines: diff.split("\n").length }, ref);

  // 2. Compare code and docs.
  const before = await docCheck(SANDBOX, `${pr.id}-before`);
  audit("desk", "docs.checked", { when: "after merge", ok: before.ok, examples: before.examples, problems: before.problems }, ref);
  const input = `MERGED PR ${pr.id}: ${pr.title}\n\nDIFF:\n${clip(diff, 6000)}\n\nCURRENT SOURCE (src/index.js):\n${read("src/index.js")}\n\nCURRENT DOCS:\n${docsBundle()}\n\nMECHANICAL CHECK PROBLEMS:\n${JSON.stringify(before.problems)}`;
  const a = await core.omegaCall({ config, audit, pool, specPath: path.join(ROOT, "omega", "auditor.agent.json"), input, role: "docs-auditor", ref, cwd: OMEGA_WORK });
  rec.findings = a?.findings ?? [];
  rec.summary = a?.summary ?? null;
  const drift = !before.ok || !!a?.drift;
  audit("desk", drift ? "docs.drift_found" : "docs.in_sync", { omega_drift: a?.drift ?? null, omega_findings: rec.findings.length, check_problems: before.problems.length, omega_available: !!a }, ref);
  if (!drift) { rec.status = a ? "in_sync" : "check_only_in_sync"; return done(rec); }

  // 3. Tirion updates the docs on a branch.
  if (state.fixesUsed >= config.tirion.maxFixesPerRun || !core.fixBudgetSeconds(config, deadline)) {
    audit("desk", "fix.deferred", { reason: state.fixesUsed >= config.tirion.maxFixesPerRun ? "maxFixesPerRun reached" : "not enough time left in the run" }, ref);
    rec.status = "drift_unfixed"; return done(rec);
  }
  state.fixesUsed++;
  const branch = `docs/after-${pr.id}`;
  await git(["checkout", "-q", "-B", branch, "main"]);
  audit("desk", "git.branch_created", { branch, base: "main" }, ref);
  const reset = async () => { await git(["checkout", "-q", "--", "."]); await git(["clean", "-q", "-fd", "--", "docs"]); };
  const result = await core.tirionCall({ config, audit, pool, cwd: SANDBOX, prompt: fixPrompt(pr, rec.findings, before.problems), ref, artifactsDir: dir, reset, deadline });
  if (result) { state.costUsdMicros += result.usd; rec.cost_usd = result.usd / 1e6; rec.tirion_session = result.session_id; }

  // 4. Verify: doc check passes, only docs changed, tests still pass.
  const after = await docCheck(SANDBOX, `${pr.id}-after`);
  const changed = await core.changedFiles(git);
  const outside = changed.filter((f) => !/^(README\.md|docs\/)/.test(f) && !f.startsWith(".tirion"));
  const tests = await core.run(process.execPath, ["--test"], { cwd: SANDBOX, timeoutMs: 120000 });
  await git(["add", "-A", "--", "README.md", "docs"]);
  const patch = (await git(["diff", "--cached"])).stdout;
  writeText(path.join(dir, "docs.patch"), patch);
  const verified = !!result && after.ok && outside.length === 0 && tests.code === 0 && !!patch;
  audit("desk", "docs.verified", { verified, check_ok: after.ok, remaining_problems: after.problems, files_changed: changed, files_outside_scope: outside, tests_exit: tests.code, patch_sha256: sha256(patch) }, ref);

  if (patch) {
    await git(["commit", "-q", "-m", `${verified ? "Update docs" : "UNVERIFIED docs update"} after ${pr.id}: ${pr.title}\n\nWritten by Tirion (${result?.model ?? "no model"}, session ${result?.session_id ?? "-"}). Run ${runId}.`]);
    rec.commit = (await git(["rev-parse", "HEAD"])).stdout.trim();
    audit("desk", "git.commit", { branch, commit: rec.commit, verified }, ref);
  }
  let gate = { allowed: true, gate: "not_needed" };
  if (patch && verified) {
    rec.sonar = await core.sonarScan({ sonar, audit, cwd: SANDBOX, ref, artifactsDir: dir, version: `${runId}-${pr.id}`, sources: ".", tests: "test" });
    gate = core.sonarMergeGate(sonar, rec.sonar);
    audit("desk", gate.allowed ? "merge.gate_passed" : "merge.blocked_by_sonar", { branch, sonar_gate: gate.gate }, ref);
  }
  await git(["checkout", "-q", "-f", "main"]);
  await git(["clean", "-q", "-fd", "--", "docs"]);
  if (patch && verified && !gate.allowed) {
    rec.status = "blocked_by_sonar";
  } else if (patch && verified) {
    // Docs-only, verified, and the SonarCloud gate (when configured) passed: merge it
    // so the next merge is compared against fixed docs.
    const mm = await git(["merge", "--no-ff", "-q", "-m", `Merge ${branch}: docs updated after ${pr.id}`, branch]);
    rec.status = mm.code === 0 ? "docs_fixed" : "docs_fixed_merge_failed";
    audit("desk", "docs.fix_merged", { branch, merged: mm.code === 0 }, ref);
  } else {
    rec.status = patch ? "docs_unverified" : result ? "no_changes" : "fix_failed";
    if (!patch) await git(["branch", "-q", "-D", branch]);
  }
  rec.branch = patch ? branch : null;
  return done(rec);
}

async function done(rec) {
  rec.finishedAt = nowIso();
  state.mainHead = (await git(["rev-parse", "main"])).stdout.trim();
  audit("desk", "merge.done", { status: rec.status, findings: rec.findings?.length ?? 0, branch: rec.branch ?? null }, rec.id);
  saveState(); writeReport();
}

function writeReport(final = false) {
  const { seq, head } = audit.info();
  const rows = Object.values(state.merges).map((r) => `| ${r.id} | ${r.title} | ${r.findings?.length ?? "-"} | ${r.status} | ${r.branch ? `\`${r.branch}\`` : "-"} | ${r.tirion_session ?? "-"} |`);
  writeText(path.join(RUN, "report.md"), [
    `# Docs drift fixer - run ${runId}${final ? "" : " (in progress)"}`, ``,
    `- Started: ${state.startedAt}${final ? ` - finished: ${nowIso()}` : ""}`,
    `- Merges seen: ${Object.keys(state.merges).length} · docs updates attempted: ${state.fixesUsed} · Tirion cost: $${(state.costUsdMicros / 1e6).toFixed(4)}`,
    `- Audit log: audit.jsonl, ${seq} records, chain head ${head.slice(0, 16)}`, ``,
    `| Merge | Title | Omega findings | Status | Docs branch | Tirion session |`, `|---|---|---|---|---|---|`, ...rows, ``,
  ].join("\n"));
}

async function main() {
  const feed = readJson(path.join(ROOT, "feed", "merges.json"));
  core.fitFeed(args, feed);
  const omegaVer = await core.run(process.execPath, [config.omega.launcher, "--version"], { timeoutMs: 30000 });
  const tirionVer = await core.run(config.tirion.exe, ["--version"], { timeoutMs: 30000 });
  audit("desk", "desk.start", { desk: "docs-drift-fixer", pid: process.pid, resumed, ...args, feed_items: feed.length,
    omega: omegaVer.stdout.trim(), omega_models: config.omega.models, tirion: tirionVer.stdout.trim(), tirion_models: config.tirion.models, merges: "simulated PR feed" });
  const { baseline, reused } = await core.ensureSandbox(path.join(ROOT, "template", "mathkit"), SANDBOX, resumed);
  if (!reused) state.mainHead = baseline;
  const base = await docCheck(SANDBOX, "baseline");
  audit("desk", "desk.sandbox_ready", { path: SANDBOX, baseline_commit: baseline, reused, main_head: state.mainHead, baseline_docs_ok: base.ok, baseline_problems: base.problems });
  saveState(); writeReport();
  await core.feedLoop({ root: ROOT, feed, audit, label: "id", durationMin: args.durationMin, scale: args.scale, maxItems: args.maxItems,
    exitWhenIdle: args.exitWhenIdle, heartbeatMin: args.heartbeatMin, pollSec: args.pollSec, handle: onMerge,
    heartbeat: () => ({ merges: Object.keys(state.merges).length, docs_updates: state.fixesUsed, tirion_cost_usd: state.costUsdMicros / 1e6 }),
    onStop: async () => { saveState(); writeReport(true); },
    checkpoint: state.loop, save: saveState,
    // A merge cut off mid-way: if it had finished, keep it. Otherwise reset main
    // to the last finished merge, drop its branches, and replay it.
    onInterrupted: async (id) => {
      if (state.merges[id]?.finishedAt) return { alreadyDone: true };
      delete state.merges[id];
      return core.recoverSandbox(git, { mainHead: state.mainHead, branches: [`feature/${id}`, `docs/after-${id}`], cleanPaths: ["."] });
    } });
  const fixed = Object.values(state.merges).filter((r) => r.status === "docs_fixed").length;
  audit("desk", "desk.finish", { merges: Object.keys(state.merges).length, docs_updates: state.fixesUsed, docs_fixed: fixed, tirion_cost_usd: state.costUsdMicros / 1e6 });
  saveState(); writeReport(true);
  writeText(path.join(RUN, "result.json"), JSON.stringify({ desk: "docs-drift-fixer", runId, ok: Object.keys(state.merges).length > 0, merges: Object.keys(state.merges).length, docs_fixed: fixed }, null, 2));
}

main().catch((e) => { audit("desk", "desk.crashed", { error: String(e.stack || e) }); writeReport(true); process.exit(1); });
