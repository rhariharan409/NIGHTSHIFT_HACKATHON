#!/usr/bin/env node
// SonarQube fix desk (the "tech debt night crew") on the REAL repository.
//
// Every few minutes it reads the open SonarQube Cloud issues on main. For each one:
//   1. an Omega agent (picker) reads the issue and the code around it, decides
//      whether it is safe to fix unattended, and writes the plan;
//   2. Tirion fixes it on its own branch of a fresh clone;
//   3. the desk checks the change: only that file changed, typecheck and tests pass;
//   4. it pushes the branch and opens a pull request;
//   5. SonarQube Cloud analyses the pull request, and the desk merges it ONLY if
//      the quality gate passes. A failed gate leaves the pull request open.
// Nothing is fixed by hand: every code change in these pull requests is Tirion's.
//
// node desk.mjs [--minutes 90] [--resume] [--kind <tag>] [--fit-feed] [--max-items N]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../lib/core.mjs";

const { readJson, writeText, nowIso, clip, sha256 } = core;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(ROOT, "..", "..");
const config = core.deskConfig(path.join(ROOT, "config.json"));
const args = core.commonArgs(config);
const { runId, RUN, ARTIFACTS, OMEGA_WORK, resumed } = core.createRun(ROOT, args.kind, { resume: args.resume });
const WORK = path.join(RUN, "repo");
const git = core.gitIn(WORK);
const audit = core.createAudit(path.join(RUN, "audit.jsonl"), runId);
const pool = core.createModelPool(audit, path.join(RUN, "model-bench.json"));
const GH = config.repo.github, SQ = config.repo.sonarProject;
const AUTHOR = ["-c", "user.name=Tirion (night shift)", "-c", "user.email=nightshift-tirion@users.noreply.github.com"];
const state = { desk: "sonar-fix-desk", runId, startedAt: nowIso(), items: {}, feed: [], fixesUsed: 0, costUsdMicros: 0, loop: {} };
if (resumed) core.loadState(RUN, state);
const saveState = () => writeText(path.join(RUN, "state.json"), JSON.stringify(state, null, 2));
const minutesLeft = (deadline) => (deadline - Date.now()) / 60000;

// ---------- SonarQube Cloud and GitHub ----------
async function getJson(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  return { status: r.status, body };
}
const sonar = (q) => getJson(`https://sonarcloud.io/api/${q}`);

async function openIssues() {
  const r = await sonar(`issues/search?componentKeys=${SQ}&branch=main&resolved=false&types=CODE_SMELL,BUG,VULNERABILITY&ps=100`);
  if (r.status !== 200) throw new Error(`SonarQube issues/search answered ${r.status}`);
  const rank = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2, MINOR: 3, INFO: 4 };
  return r.body.issues
    .map((i) => ({ key: i.key, rule: i.rule, severity: i.severity, type: i.type, message: i.message,
      file: i.component.slice(i.component.indexOf(":") + 1), line: i.line ?? null }))
    .sort((a, b) => rank[a.severity] - rank[b.severity] || a.file.localeCompare(b.file));
}

// The GitHub login git already keeps for this machine, read when needed and
// never written to the audit log, the state file or the console.
async function githubToken() {
  const r = await core.run("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n", timeoutMs: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } });
  const m = /^password=(.+)$/m.exec(r.stdout);
  return m ? m[1].trim() : null;
}
async function github(method, p, body) {
  const token = await githubToken();
  if (!token) throw new Error("no GitHub login saved for git on this machine");
  return getJson(`https://api.github.com/repos/${GH}${p}`, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "nightshift-sonar-fix-desk" } });
}

// ---------- the working clone ----------
async function ensureClone() {
  if (!fs.existsSync(path.join(WORK, ".git"))) {
    const r = await core.run("git", ["clone", "-q", `https://github.com/${GH}.git`, WORK], { timeoutMs: 300000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    if (r.code !== 0) throw new Error(`git clone failed: ${clip(r.stderr, 300)}`);
  }
  // Reuse the main checkout's installed packages (typecheck and tests need them).
  const nm = path.join(WORK, "node_modules");
  if (!fs.existsSync(nm)) fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), nm, "junction");
}
async function freshMain() {
  await git(["fetch", "-q", "origin"]);
  await git(["checkout", "-q", "-f", "-B", "work", "origin/main"]);
  await git(["clean", "-q", "-fd"]);
  return (await git(["rev-parse", "origin/main"])).stdout.trim();
}
const testFiles = () => {
  const script = readJson(path.join(WORK, "package.json")).scripts.test;
  return script.replace(/^tsx\s+--test\s+/, "").split(/\s+/).filter(Boolean);
};
async function checks(changed) {
  const tsc = await core.run(process.execPath, [path.join(WORK, "node_modules", "typescript", "bin", "tsc"), "--noEmit"], { cwd: WORK, timeoutMs: 300000 });
  const tests = await core.run(process.execPath, [path.join(WORK, "node_modules", "tsx", "dist", "cli.mjs"), "--test", ...testFiles()], { cwd: WORK, timeoutMs: 300000 });
  const parse = [];
  for (const f of changed.filter((x) => /\.(mjs|js)$/.test(x))) {
    const r = await core.run(process.execPath, ["--check", path.join(WORK, f)], { cwd: WORK, timeoutMs: 60000 });
    parse.push({ file: f, ok: r.code === 0 });
  }
  return { typecheck_exit: tsc.code, tests_exit: tests.code, tests_tail: clip(tests.stdout.split("\n").filter((l) => /^ℹ (pass|fail)/.test(l)).join(" "), 200),
    parse, ok: tsc.code === 0 && tests.code === 0 && parse.every((p) => p.ok), tsc_errors: tsc.code === 0 ? null : clip(tsc.stdout, 800) };
}

function snippet(file, line) {
  const lines = fs.readFileSync(path.join(WORK, file), "utf8").split("\n");
  const at = (line ?? 1) - 1, from = Math.max(0, at - 12), to = Math.min(lines.length, at + 13);
  return lines.slice(from, to).map((l, i) => `${String(from + i + 1).padStart(4)}${from + i === at ? " >" : "  "} ${l}`).join("\n");
}

function fixPrompt(issue, pick) {
  const retry = issue.previousPatch ? [
    `IMPORTANT: this is attempt ${issue.attempt}. Your previous change for this issue was merged, but SonarQube Cloud analysed main again and STILL reports the same issue, so that change did not fix it.`,
    `Previous change (do not repeat it; the problem is still there):`, "```diff", clip(issue.previousPatch, 3000), "```",
    `Also make sure the code still behaves exactly as it did before your previous change for normal input.`, ``] : [];
  return [
    ...retry,
    `SonarQube Cloud reports this open issue on the main branch of this repository:`,
    `- Rule: ${issue.rule} (${issue.severity} ${issue.type})`,
    `- File: ${issue.file}, line ${issue.line ?? "-"}`,
    `- Message: ${issue.message}`, ``,
    `Plan from the Omega issue picker: ${pick.plan}`, ``,
    `Fix this one issue without changing what the code does for normal input. Keep the change as small as possible.`,
    `Rules:`,
    `- Edit only ${issue.file}. Do not touch tests, fixtures or anything under nightshift-events/audit-logs/.`,
    `- For a regular-expression backtracking issue (S8786), rewrite the pattern or the parsing so it cannot backtrack super-linearly and still matches exactly the same input.`,
    `- Do not run git, do not commit or push, and do not use the network. The desk checks, commits and opens the pull request.`,
    `Finish with one sentence saying what you changed.`,
  ].join("\n");
}

// ---------- one SonarQube issue ----------
async function handleIssue(issue, { deadline }) {
  const sonarKey = issue.issueKey ?? issue.key;
  const ref = `${path.basename(issue.file)}:${issue.line ?? "-"}${issue.attempt > 1 ? ` (attempt ${issue.attempt})` : ""}`;
  const dir = path.join(ARTIFACTS, issue.key.replace(/[^A-Za-z0-9_-]/g, "_"));
  const rec = (state.items[issue.key] ??= { key: issue.key, issueKey: sonarKey, attempt: issue.attempt ?? 1, rule: issue.rule, severity: issue.severity, file: issue.file, line: issue.line, message: issue.message, status: "started" });

  // Fixed already, e.g. by an earlier merge tonight?
  const now = await sonar(`issues/search?componentKeys=${SQ}&issues=${sonarKey}&branch=main`);
  const live = now.body?.issues?.[0];
  if (live && live.status !== "OPEN" && live.status !== "CONFIRMED" && live.status !== "REOPENED") {
    audit("sonar", "issue.already_closed", { status: live.status, resolution: live.resolution ?? null }, ref);
    rec.status = "already_closed"; return done(rec, ref);
  }

  if (!rec.pr) {
    if (minutesLeft(deadline) < config.repo.minMinutesForFix) {
      audit("desk", "fix.deferred", { reason: "not enough time left for fix, checks and the SonarQube gate" }, ref);
      rec.status = "deferred"; return done(rec, ref);
    }
    const base = await freshMain();
    if (!fs.existsSync(path.join(WORK, issue.file))) {
      audit("desk", "issue.file_missing", { file: issue.file, base }, ref);
      rec.status = "file_missing"; return done(rec, ref);
    }
    audit("desk", "issue.read", { rule: issue.rule, severity: issue.severity, type: issue.type, file: issue.file, line: issue.line, message: issue.message, base }, ref);

    // 1. Omega picks: safe to fix unattended, and how.
    const input = JSON.stringify({ attempt: issue.attempt ?? 1, previous_fix_did_not_work: !!issue.previousPatch, rule: issue.rule, severity: issue.severity, type: issue.type, message: issue.message, file: issue.file, line: issue.line })
      + `\n\nCODE AROUND LINE ${issue.line ?? "-"} (marked with >):\n${snippet(issue.file, issue.line)}`;
    rec.pick ??= await core.omegaCall({ config, audit, pool, specPath: path.join(ROOT, "omega", "picker.agent.json"), input, role: "picker", ref, cwd: OMEGA_WORK });
    saveState();
    if (!rec.pick) { rec.status = "omega_unavailable"; return done(rec, ref); }
    if (!rec.pick.safe) {
      audit("desk", "issue.left_for_human", { risk: rec.pick.risk, reason: rec.pick.reason }, ref);
      rec.status = "left_for_human"; return done(rec, ref);
    }
    audit("desk", "issue.picked", { risk: rec.pick.risk, plan: rec.pick.plan }, ref);

    // 2. Tirion fixes it on a branch.
    if (state.fixesUsed >= config.tirion.maxFixesPerRun) {
      audit("desk", "fix.deferred", { reason: "maxFixesPerRun reached" }, ref);
      rec.status = "deferred"; return done(rec, ref);
    }
    state.fixesUsed++; saveState();
    const branch = `nightshift/sonar-${sonarKey.slice(-12).toLowerCase().replace(/[^a-z0-9]/g, "")}${(issue.attempt ?? 1) > 1 ? `-try${issue.attempt}` : ""}`;
    await git(["checkout", "-q", "-f", "-B", branch, "origin/main"]);
    audit("desk", "git.branch_created", { branch, base }, ref);
    const reset = async () => { await git(["checkout", "-q", "-f", "--", "."]); await git(["clean", "-q", "-fd"]); };
    const result = await core.tirionCall({ config, audit, pool, cwd: WORK, prompt: fixPrompt(issue, rec.pick), ref, artifactsDir: dir, reset, deadline });
    if (result) { state.costUsdMicros += result.usd; rec.cost_usd = result.usd / 1e6; rec.tirion_session = result.session_id; rec.tirion_model = result.model; }

    // 3. Check Tirion's change.
    const changed = (await core.changedFiles(git)).filter((f) => !f.startsWith(".tirion"));
    const outside = changed.filter((f) => f !== issue.file);
    const c = changed.length ? await checks(changed) : null;
    const diff = (await git(["diff"])).stdout;
    writeText(path.join(dir, "tirion.patch"), diff);
    const verified = !!result && changed.includes(issue.file) && outside.length === 0 && !!c?.ok;
    audit("desk", "fix.verified", { verified, files_changed: changed, files_outside_scope: outside, ...(c ?? {}), patch_sha256: sha256(diff), patch_lines: diff.split("\n").length }, ref);
    if (!verified) {
      await reset(); await git(["checkout", "-q", "-f", "work"]); await git(["branch", "-q", "-D", branch]);
      rec.status = !result ? "tirion_failed" : !changed.length ? "no_changes" : outside.length ? "out_of_scope" : "checks_failed";
      return done(rec, ref);
    }

    // 4. Commit as Tirion, push, open the pull request.
    await git([...AUTHOR, "commit", "-q", "-a", "-m", `Fix SonarQube ${issue.rule} in ${issue.file}:${issue.line ?? "-"}`, "-m",
      `${issue.message}\n\nWritten by Tirion (${result.model}, session ${result.session_id}). Picked by the Omega issue picker (risk ${rec.pick.risk}). `
      + `Typecheck and tests passed before commit. Merged only if SonarQube's quality gate passes on the pull request. Night shift run ${runId}.`]);
    rec.commit = (await git(["rev-parse", "HEAD"])).stdout.trim();
    const push = await git(["push", "-q", "-f", "-u", "origin", branch]);
    audit("desk", "git.pushed", { branch, commit: rec.commit, exit_code: push.code }, ref);
    if (push.code !== 0) { rec.status = "push_failed"; return done(rec, ref); }
    let pr = await github("POST", "/pulls", { title: `Night shift: fix SonarQube ${issue.rule} in ${issue.file}`, head: branch, base: "main",
      body: [`SonarQube Cloud issue \`${sonarKey}\` on main${(issue.attempt ?? 1) > 1 ? ` (attempt ${issue.attempt}: the previous fix was merged but SonarQube still reported the issue)` : ""}: **${issue.message}** (${issue.severity} ${issue.type}, \`${issue.file}:${issue.line ?? "-"}\`).`, ``,
        `- **Picked by** the Omega issue picker: risk ${rec.pick.risk}. Plan: ${rec.pick.plan}`,
        `- **Fixed by** Tirion (${result.model}, session \`${result.session_id}\`).`,
        `- **Checked by** the desk before this PR: only \`${issue.file}\` changed; typecheck and tests pass.`,
        `- **Merged** by the desk only if SonarQube's quality gate passes on this pull request.`, ``,
        `Night shift run \`${runId}\`; every step is in that run's hash-chained audit log.`].join("\n") });
    if (pr.status === 422) {
      const owner = GH.split("/")[0];
      const list = await github("GET", `/pulls?state=open&head=${owner}:${branch}`);
      pr = { status: 201, body: list.body?.[0] };
    }
    if (pr.status !== 201 || !pr.body?.number) { audit("github", "pr.open_failed", { status: pr.status, message: pr.body?.message ?? null }, ref); rec.status = "pr_failed"; return done(rec, ref); }
    rec.pr = pr.body.number; rec.prUrl = pr.body.html_url; rec.branch = branch; saveState();
    audit("github", "pr.opened", { pr: rec.pr, url: rec.prUrl, branch, commit: rec.commit }, ref);
  } else {
    audit("desk", "pr.resumed", { pr: rec.pr, note: "pull request was already open before the interruption; waiting for its gate" }, ref);
  }

  // 5. SonarQube's quality gate on the pull request decides.
  const gate = await waitGate(rec.pr, ref, deadline);
  rec.gate = gate.status;
  if (gate.status !== "OK") {
    audit("desk", gate.status === "ERROR" ? "merge.blocked_by_sonar" : "merge.gate_pending", { pr: rec.pr, gate: gate.status, note: "pull request left open; not merged" }, ref);
    rec.status = gate.status === "ERROR" ? "blocked_by_sonar" : "gate_pending"; return done(rec, ref);
  }
  audit("desk", "merge.gate_passed", { pr: rec.pr }, ref);
  const m = await github("PUT", `/pulls/${rec.pr}/merge`, { merge_method: "squash", commit_title: `Fix SonarQube ${issue.rule} in ${issue.file} (#${rec.pr})` });
  if (m.status !== 200) {
    audit("github", "pr.merge_failed", { pr: rec.pr, status: m.status, message: m.body?.message ?? null }, ref);
    rec.status = "merge_failed"; return done(rec, ref);
  }
  rec.merged = true; rec.mergeSha = m.body.sha; rec.mergedAt = nowIso(); rec.patch = clip(fs.readFileSync(path.join(dir, "tirion.patch"), "utf8"), 4000);
  audit("github", "pr.merged", { pr: rec.pr, sha: m.body.sha, method: "squash" }, ref);
  await github("DELETE", `/git/refs/heads/${rec.branch}`).catch(() => null);
  rec.status = "merged"; return done(rec, ref);
}

async function waitGate(pr, ref, deadline) {
  const until = Math.min(deadline - 60000, Date.now() + config.repo.gateTimeoutMinutes * 60000);
  audit("sonar", "sonar.pr_wait", { pr, timeout_min: Math.round((until - Date.now()) / 60000) }, ref);
  while (Date.now() < until) {
    const r = await sonar(`qualitygates/project_status?projectKey=${SQ}&pullRequest=${pr}`).catch(() => null);
    const s = r?.status === 200 ? r.body.projectStatus : null;
    if (s && s.status !== "NONE") {
      audit("sonar", "sonar.pr_gate", { pr, status: s.status, conditions: (s.conditions ?? []).map((c) => ({ metric: c.metricKey, status: c.status, actual: c.actualValue })) }, ref);
      return { status: s.status };
    }
    await core.sleep(15000);
  }
  audit("sonar", "sonar.pr_gate", { pr, status: "TIMEOUT", note: "no SonarQube result in time" }, ref);
  return { status: "TIMEOUT" };
}

async function done(rec, ref) {
  rec.finishedAt = nowIso();
  audit("desk", "issue.done", { status: rec.status, pr: rec.pr ?? null, merged: !!rec.merged }, ref);
  saveState(); writeReport();
}

// After merges, SonarQube re-analyses main: record which merged fixes it closed.
// A merged fix SonarQube still reports after re-analysing main did not work:
// say so, and give it back to Tirion once more with its previous change.
async function confirmClosed(feed) {
  const a = await sonar(`project_analyses/search?project=${SQ}&branch=main&ps=1`).catch(() => null);
  const lastAnalysis = a?.body?.analyses?.[0]?.date ? Date.parse(a.body.analyses[0].date) : 0;
  for (const rec of Object.values(state.items).filter((r) => r.merged && !r.closedOnMain && !r.stillOpen)) {
    const sk = rec.issueKey ?? rec.key, ref = `${path.basename(rec.file)}:${rec.line ?? "-"}`;
    const r = await sonar(`issues/search?componentKeys=${SQ}&issues=${sk}&branch=main`).catch(() => null);
    const i = r?.body?.issues?.[0];
    if (i && i.status !== "OPEN" && i.status !== "REOPENED" && i.status !== "CONFIRMED") {
      rec.closedOnMain = nowIso();
      audit("sonar", "sonar.issue_closed_on_main", { key: sk, status: i.status, resolution: i.resolution ?? null, pr: rec.pr }, ref);
    } else if (i && rec.mergedAt && lastAnalysis > Date.parse(rec.mergedAt) + 30000) {
      rec.stillOpen = nowIso();
      const retry = (rec.attempt ?? 1) < 2 && feed;
      audit("sonar", "sonar.issue_still_open_after_merge", { key: sk, pr: rec.pr, main_analysed_at: new Date(lastAnalysis).toISOString(),
        note: "the merged change passed the gate (no NEW issues) but did not remove this issue", retry: !!retry }, ref);
      if (retry) {
        const elapsed = state.loop.startedMs ? (Date.now() - state.loop.startedMs) / 60000 : 0;
        feed.push({ key: `${sk}#2`, issueKey: sk, attempt: 2, previousPatch: rec.patch ?? "", rule: rec.rule, severity: rec.severity, type: i.type, message: i.message,
          file: i.component.slice(i.component.indexOf(":") + 1), line: i.line ?? rec.line, releaseAtMinute: (elapsed + 1) * (args.scale || 1) });
      }
    }
  }
  saveState();
}

function writeReport(final = false) {
  const { seq, head } = audit.info();
  const rows = Object.values(state.items).map((r) => `| ${r.severity} ${r.rule} | \`${r.file}:${r.line ?? "-"}\` | ${r.pick ? `${r.pick.safe ? "fix" : "leave"} (${r.pick.risk})` : "-"} | ${r.status} | ${r.pr ? `[#${r.pr}](${r.prUrl})` : "-"} | ${r.gate ?? "-"} | ${r.closedOnMain ? "yes" : r.merged ? "pending" : "-"} | ${r.tirion_session ?? "-"} |`);
  const count = (s) => Object.values(state.items).filter((r) => r.status === s).length;
  writeText(path.join(RUN, "report.md"), [
    `# SonarQube fix desk - run ${runId}${final ? "" : " (in progress)"}`, ``,
    `- Repository: ${GH} · SonarQube project: ${SQ}`,
    `- Issues handled: ${Object.keys(state.items).length} · merged after the gate passed: ${count("merged")} · blocked by SonarQube: ${count("blocked_by_sonar")} · left for a human: ${count("left_for_human")} · Tirion cost: $${(state.costUsdMicros / 1e6).toFixed(4)}`,
    `- Audit log: audit.jsonl, ${seq} records, chain head ${head.slice(0, 16)}`, ``,
    `| Issue | Where | Omega pick | Status | Pull request | Gate | Closed on main | Tirion session |`, `|---|---|---|---|---|---|---|---|`, ...rows, ``,
  ].join("\n"));
}

async function main() {
  const omegaVer = await core.run(process.execPath, [config.omega.launcher, "--version"], { timeoutMs: 30000 });
  const tirionVer = await core.run(config.tirion.exe, ["--version"], { timeoutMs: 30000 });
  audit("desk", "desk.start", { desk: "sonar-fix-desk", pid: process.pid, resumed, ...args, repo: GH, sonar_project: SQ,
    omega: omegaVer.stdout.trim(), omega_models: config.omega.models, tirion: tirionVer.stdout.trim(), tirion_models: config.tirion.models });
  // Records from before the retry check: take the merge time and Tirion's patch from what was saved.
  for (const rec of Object.values(state.items).filter((r) => r.merged && !r.mergedAt)) {
    rec.mergedAt = rec.finishedAt;
    const f = path.join(ARTIFACTS, rec.key.replace(/[^A-Za-z0-9_-]/g, "_"), "tirion.patch");
    rec.patch = fs.existsSync(f) ? clip(fs.readFileSync(f, "utf8"), 4000) : "";
  }
  await ensureClone();
  const base = await freshMain();
  const issues = await openIssues();
  const spacing = config.repo.spacingMinutes;
  for (const i of issues) if (!state.feed.some((f) => f.key === i.key)) state.feed.push({ ...i, releaseAtMinute: 1 + state.feed.length * spacing });
  audit("sonar", "sonar.issues_read", { open_on_main: issues.length, by_severity: issues.reduce((a, i) => ({ ...a, [i.severity]: (a[i.severity] ?? 0) + 1 }), {}), queued: state.feed.length, main: base });
  audit("desk", "desk.sandbox_ready", { path: WORK, main: base, clone: `https://github.com/${GH}.git` });
  saveState(); writeReport();
  const feed = state.feed;
  core.fitFeed(args, feed);

  // New issues SonarQube finds on main during the night join the queue.
  const refresh = setInterval(() => {
    void (async () => {
      try {
        await confirmClosed(feed);
        const elapsed = state.loop.startedMs ? (Date.now() - state.loop.startedMs) / 60000 : 0;
        const fresh = (await openIssues()).filter((i) => !feed.some((f) => f.key === i.key));
        for (const i of fresh) feed.push({ ...i, releaseAtMinute: (elapsed + 1) * (args.scale || 1) });
        if (fresh.length) { audit("sonar", "sonar.new_issues", { count: fresh.length, issues: fresh.map((i) => `${i.rule} ${i.file}:${i.line ?? "-"}`) }); saveState(); }
      } catch (e) { audit("sonar", "sonar.refresh_failed", { error: String(e.message || e) }); }
    })();
  }, config.repo.refreshMinutes * 60000);

  await core.feedLoop({ root: ROOT, feed, audit, label: "key", durationMin: args.durationMin, scale: args.scale, maxItems: args.maxItems,
    exitWhenIdle: args.exitWhenIdle, heartbeatMin: args.heartbeatMin, pollSec: args.pollSec, handle: handleIssue,
    heartbeat: () => ({ issues: Object.keys(state.items).length, merged: Object.values(state.items).filter((r) => r.merged).length, fixes: state.fixesUsed, tirion_cost_usd: state.costUsdMicros / 1e6 }),
    onStop: async () => { clearInterval(refresh); saveState(); writeReport(true); },
    checkpoint: state.loop, save: saveState,
    // An issue cut off mid-way: finished ones are kept; an open pull request is
    // picked up again at the gate; anything else starts again from a clean clone.
    onInterrupted: async (key) => {
      const rec = state.items[key];
      if (rec?.finishedAt) return { alreadyDone: true };
      await git(["checkout", "-q", "-f", "work"]).catch(() => null);
      await git(["clean", "-q", "-fd"]).catch(() => null);
      return { restart_from: rec?.pr ? `pull request #${rec.pr} (waiting for its SonarQube gate)` : "the beginning (no pull request yet)" };
    } });
  clearInterval(refresh);
  await confirmClosed(null).catch(() => null);
  const merged = Object.values(state.items).filter((r) => r.merged).length;
  audit("desk", "desk.finish", { issues: Object.keys(state.items).length, fixes: state.fixesUsed, merged,
    blocked_by_sonar: Object.values(state.items).filter((r) => r.status === "blocked_by_sonar").length, tirion_cost_usd: state.costUsdMicros / 1e6 });
  saveState(); writeReport(true);
  writeText(path.join(RUN, "result.json"), JSON.stringify({ desk: "sonar-fix-desk", runId, ok: true, issues: Object.keys(state.items).length, merged }, null, 2));
}

main().catch((e) => { audit("desk", "desk.crashed", { error: String(e.stack || e) }); writeReport(true); process.exit(1); });
