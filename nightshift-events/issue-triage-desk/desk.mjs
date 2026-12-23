#!/usr/bin/env node
// Issue triage desk: an Omega team labels new issues, spots duplicates and
// reproduces bugs; Tirion drafts fixes for the simple ones; SonarCloud checks
// each draft. Every action lands in the run's hash-chained audit log.
//
// node desk.mjs [--minutes 360] [--scale 1] [--max-items N] [--exit-when-idle]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../lib/core.mjs";

const { readJson, writeText, sha256, nowIso, clip } = core;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = core.deskConfig(path.join(ROOT, "config.json"));
const args = core.commonArgs(config);
const { runId, RUN, ARTIFACTS, OMEGA_WORK, resumed } = core.createRun(ROOT, args.kind, { resume: args.resume });
const SANDBOX = path.join(RUN, "tinyshop");
const git = core.gitIn(SANDBOX);
const audit = core.createAudit(path.join(RUN, "audit.jsonl"), runId);
const pool = core.createModelPool(audit, path.join(RUN, "model-bench.json"));
const sonar = core.sonarSettings(config);
const state = { desk: "issue-triage-desk", runId, startedAt: nowIso(), issues: {}, fixesUsed: 0, costUsdMicros: 0, loop: {} };
if (resumed) core.loadState(RUN, state);
const saveState = () => writeText(path.join(RUN, "state.json"), JSON.stringify(state, null, 2));
const omega = (role, spec, input, ref) => core.omegaCall({ config, audit, pool, specPath: path.join(ROOT, "omega", spec), input, role, ref, cwd: OMEGA_WORK });

function sourceBundle() {
  return ["src/format.js", "src/discount.js", "src/cart.js", "src/inventory.js", "README.md"]
    .map((f) => `--- ${f} ---\n${fs.readFileSync(path.join(SANDBOX, f), "utf8")}`).join("\n");
}

function fixPrompt(n, issue) {
  return [
    `You are drafting a fix for GitHub issue #${n} in this repository (tinyshop, a JavaScript ES-module shop library; money is integer cents).`,
    ``, `Issue title: ${issue.title}`, `Issue body: ${issue.body}`, ``,
    `A reproduction script at .repro/issue-${n}.mjs fails today and must pass after your fix. Run it with: node .repro/issue-${n}.mjs`,
    `Rules:`,
    `- Make the smallest correct change, in src/ only. Keep every other behaviour the same.`,
    `- Do not edit anything in .repro/ or the existing tests. You may add one regression test file under test/.`,
    `- Run \`node --test\` and the reproduction script to confirm both pass.`,
    `- Do not run git, do not commit, and do not use the network.`,
    `Finish with a two-sentence summary of what you changed and why.`,
  ].join("\n");
}

async function draftFix(n, issue, pristine, dir, deadline) {
  const ref = `#${n}`, branch = `fix/issue-${n}`;
  await git(["checkout", "-q", "-B", branch, "main"]);
  audit("desk", "git.branch_created", { branch, base: "main" }, ref);
  const reset = async () => { await git(["checkout", "-q", "--", "."]); await git(["clean", "-q", "-fd", "--", "src", "test"]); };
  const result = await core.tirionCall({ config, audit, pool, cwd: SANDBOX, prompt: fixPrompt(n, issue), ref, artifactsDir: dir, reset, deadline });
  const fix = { branch, status: "failed", tirion_session: result?.session_id ?? null, model: result?.model ?? null };
  if (result) { state.costUsdMicros += result.usd; fix.cost_usd = result.usd / 1e6; fix.summary = result.final_text; }

  // Verify with the pristine repro, so editing its own copy cannot make it pass.
  const verifyFile = path.join(SANDBOX, ".repro", `verify-${n}.mjs`);
  fs.copyFileSync(pristine, verifyFile);
  const repro = await core.runFenced(SANDBOX, verifyFile, config.repro.timeoutSeconds);
  const tests = await core.run(process.execPath, ["--test"], { cwd: SANDBOX, timeoutMs: 120000 });
  const changed = await core.changedFiles(git);
  const outside = changed.filter((f) => !/^(src|test)\//.test(f) && !f.startsWith(".tirion"));
  await git(["add", "-A", "--", "src", "test"]);
  const diff = (await git(["diff", "--cached"])).stdout;
  writeText(path.join(dir, "fix.patch"), diff);
  fix.verified = !!result && repro.code === 0 && tests.code === 0 && !!diff && outside.length === 0;
  audit("desk", "fix.verified", { verified: fix.verified, repro_exit: repro.code, tests_exit: tests.code, files_changed: changed,
    files_outside_scope: outside, diff_sha256: sha256(diff), tests_tail: clip(tests.stdout.split("\n").slice(-12).join("\n"), 800) }, ref);

  if (diff) {
    await git(["commit", "-q", "-m", `${fix.verified ? "Draft fix" : "UNVERIFIED draft"} for #${n}: ${issue.title}\n\nDrafted by Tirion (${fix.model ?? "no model"}, session ${fix.tirion_session}). Run ${runId}.`]);
    fix.commit = (await git(["rev-parse", "HEAD"])).stdout.trim();
    fix.status = fix.verified ? "verified" : "unverified";
    audit("desk", "git.commit", { branch, commit: fix.commit, verified: fix.verified }, ref);
    fix.sonar = await core.sonarScan({ sonar, audit, cwd: SANDBOX, ref, artifactsDir: dir, version: `${runId}-issue-${n}` });
  } else {
    fix.status = result ? "no_changes" : "failed";
    audit("desk", "fix.no_changes", { branch, tirion_completed: !!result }, ref);
  }
  await git(["checkout", "-q", "-f", "main"]);
  await git(["clean", "-q", "-fd", "--", "src", "test"]);
  if (!diff) await git(["branch", "-q", "-D", branch]);
  return fix;
}

function finish(rec) {
  rec.labels = [...new Set(rec.labels)];
  rec.finishedAt = nowIso();
  audit("desk", "github.labels_proposed", { labels: rec.labels, applied: false, mode: "read-only" }, `#${rec.number}`);
  audit("desk", "triage.done", { status: rec.status, type: rec.type ?? null, duplicate_of: rec.duplicate_of ?? null, repro: rec.repro ?? null, fix: rec.fix?.status ?? null }, `#${rec.number}`);
  saveState(); writeReport();
}

async function triage(issue, { deadline }) {
  const n = issue.number, ref = `#${n}`;
  const rec = (state.issues[n] = { number: n, title: issue.title, body: issue.body, receivedAt: nowIso(), labels: [], status: "received" });
  const dir = path.join(ARTIFACTS, `issue-${n}`);
  writeText(path.join(dir, "issue.json"), JSON.stringify(issue, null, 2));
  audit("github(sim)", "github.issue_opened", { title: issue.title, author: issue.author, body_sha256: sha256(issue.body) }, ref);
  const issueText = `ISSUE #${n}\nTitle: ${issue.title}\nBody: ${issue.body}`;
  const src = sourceBundle();

  const label = await omega("labeler", "labeler.agent.json", `${issueText}\n\nREPOSITORY SOURCE:\n${src}`, ref);
  if (!label) { rec.status = "label_failed"; rec.labels = ["needs-triage"]; return finish(rec); }
  Object.assign(rec, { type: label.type, area: label.area, severity: label.severity, simple: !!label.simple, labels: [...(label.labels ?? [])] });

  const earlier = Object.values(state.issues).filter((i) => i.number !== n && i.status !== "label_failed");
  if (earlier.length) {
    const list = earlier.map((i) => `#${i.number} [${i.labels.join(", ")}] ${i.title} — ${clip(i.body, 300)}`).join("\n");
    const dup = await omega("deduper", "deduper.agent.json", `NEW ${issueText}\n\nEARLIER ISSUES:\n${list}`, ref);
    if (dup?.duplicate_of && dup.confidence >= config.omega.duplicateConfidence && state.issues[dup.duplicate_of]) {
      Object.assign(rec, { duplicate_of: dup.duplicate_of, status: "duplicate" });
      rec.labels.push("duplicate");
      audit("desk", "triage.duplicate", { duplicate_of: dup.duplicate_of, confidence: dup.confidence }, ref);
      return finish(rec);
    }
  }
  if (rec.type !== "bug") { rec.status = "labeled"; return finish(rec); }

  const rep = await omega("reproducer", "reproducer.agent.json", `${issueText}\n\nREPOSITORY SOURCE:\n${src}`, ref);
  if (!rep?.script) { rec.status = "repro_failed"; rec.labels.push("needs-repro"); return finish(rec); }
  const pristine = path.join(dir, "repro.mjs");
  writeText(pristine, rep.script);
  if (core.FORBIDDEN.test(rep.script)) {
    Object.assign(rec, { repro: "refused", status: "repro_refused" }); rec.labels.push("needs-repro");
    audit("desk", "repro.refused", { reason: "script uses a forbidden API", script_sha256: sha256(rep.script) }, ref);
    return finish(rec);
  }
  const reproFile = path.join(SANDBOX, ".repro", `issue-${n}.mjs`);
  fs.copyFileSync(pristine, reproFile);
  const r = await core.runFenced(SANDBOX, reproFile, config.repro.timeoutSeconds);
  rec.repro = core.classifyRepro(r);
  audit("desk", "repro.ran", { outcome: rec.repro, exit_code: r.code, ms: r.ms, script_sha256: sha256(rep.script), expected: rep.expected,
    stderr: clip(r.stderr, 800), sandbox: "node --permission, read-only to sandbox" }, ref);
  if (rec.repro !== "reproduced") {
    rec.labels.push(rec.repro === "not_reproduced" ? "cannot-reproduce" : "needs-repro"); rec.status = rec.repro; return finish(rec);
  }
  rec.labels.push("reproduced");
  if (!rec.simple) { rec.labels.push("needs-human"); rec.status = "reproduced"; return finish(rec); }
  if (state.fixesUsed >= config.tirion.maxFixesPerRun || !core.fixBudgetSeconds(config, deadline)) {
    audit("desk", "fix.deferred", { reason: state.fixesUsed >= config.tirion.maxFixesPerRun ? "maxFixesPerRun reached" : "not enough time left in the run" }, ref);
    rec.status = "reproduced"; return finish(rec);
  }
  state.fixesUsed++;
  rec.fix = await draftFix(n, issue, pristine, dir, deadline);
  rec.labels.push(rec.fix.status === "verified" ? "fix-drafted" : "fix-attempted");
  rec.status = `fix_${rec.fix.status}`;
  return finish(rec);
}

function writeReport(final = false) {
  const { seq, head } = audit.info();
  const rows = Object.values(state.issues).sort((a, b) => a.number - b.number).map((i) =>
    `| #${i.number} | ${i.title.replace(/\|/g, "/")} | ${i.type ?? "-"} | ${i.labels.join(", ")} | ${i.duplicate_of ? "#" + i.duplicate_of : "-"} | ${i.repro ?? "-"} | ${i.fix ? `${i.fix.status} (\`${i.fix.branch}\`)` : "-"} | ${i.fix?.tirion_session ?? "-"} | ${i.fix?.sonar?.status ?? "-"} |`);
  const counts = {};
  for (const i of Object.values(state.issues)) counts[i.status] = (counts[i.status] ?? 0) + 1;
  writeText(path.join(RUN, "report.md"), [
    `# Issue triage desk - run ${runId}${final ? "" : " (in progress)"}`, ``,
    `- Started: ${state.startedAt}${final ? ` - finished: ${nowIso()}` : ""}`,
    `- Planned length: ${args.durationMin} min, feed clock x${args.scale}`,
    `- Issues triaged: ${Object.keys(state.issues).length}; Tirion fixes attempted: ${state.fixesUsed}; Tirion cost: $${(state.costUsdMicros / 1e6).toFixed(4)}`,
    `- Outcomes: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ") || "none yet"}`,
    `- GitHub: simulated feed, read-only (labels proposed, nothing posted)`,
    `- SonarCloud: ${sonar.token && sonar.projectKey ? `${sonar.organization}/${sonar.projectKey}` : "not configured - scans skipped"}`,
    `- Audit log: audit.jsonl, ${seq} records, chain head ${head.slice(0, 16)}`, ``,
    `| Issue | Title | Type | Labels | Duplicate of | Repro | Fix | Tirion session | Sonar |`,
    `|---|---|---|---|---|---|---|---|---|`, ...rows, ``,
  ].join("\n"));
}

async function main() {
  const feed = readJson(path.join(ROOT, "feed", "issues.json"));
  core.fitFeed(args, feed);
  const omegaVer = await core.run(process.execPath, [config.omega.launcher, "--version"], { timeoutMs: 30000 });
  const tirionVer = await core.run(config.tirion.exe, ["--version"], { timeoutMs: 30000 });
  audit("desk", "desk.start", { desk: "issue-triage-desk", pid: process.pid, resumed, ...args, feed_items: feed.length,
    omega: omegaVer.stdout.trim(), omega_models: config.omega.models, tirion: tirionVer.stdout.trim(), tirion_models: config.tirion.models,
    sonar: { host: sonar.hostUrl, project: sonar.projectKey || null, token_present: !!sonar.token }, github: "simulated feed, read-only" });
  const { baseline, reused } = await core.ensureSandbox(path.join(ROOT, "template", "tinyshop"), SANDBOX, resumed);
  audit("desk", "desk.sandbox_ready", { path: SANDBOX, baseline_commit: baseline, reused });
  saveState(); writeReport();
  await core.feedLoop({ root: ROOT, feed, audit, label: "number", durationMin: args.durationMin, scale: args.scale, maxItems: args.maxItems,
    exitWhenIdle: args.exitWhenIdle, heartbeatMin: args.heartbeatMin, pollSec: args.pollSec, handle: triage,
    heartbeat: () => ({ triaged: Object.keys(state.issues).length, tirion_cost_usd: state.costUsdMicros / 1e6 }),
    onStop: async () => { saveState(); writeReport(true); },
    checkpoint: state.loop, save: saveState,
    // An issue cut off mid-triage: if it had finished, keep it; otherwise drop its
    // half-made record and fix branch, put the sandbox back on main, redo it.
    onInterrupted: async (n) => {
      if (state.issues[n]?.finishedAt) return { alreadyDone: true };
      delete state.issues[n];
      return core.recoverSandbox(git, { branches: [`fix/issue-${n}`], cleanPaths: ["src", "test"] });
    } });
  const verified = Object.values(state.issues).filter((i) => i.fix?.status === "verified").length;
  audit("desk", "desk.finish", { triaged: Object.keys(state.issues).length, fixes_attempted: state.fixesUsed, verified_fixes: verified, tirion_cost_usd: state.costUsdMicros / 1e6 });
  saveState(); writeReport(true);
  writeText(path.join(RUN, "result.json"), JSON.stringify({ desk: "issue-triage-desk", runId, ok: Object.keys(state.issues).length > 0 && Object.values(state.issues).every((i) => i.status !== "label_failed"), triaged: Object.keys(state.issues).length, verified }, null, 2));
}

main().catch((e) => { audit("desk", "desk.crashed", { error: String(e.stack || e) }); writeReport(true); process.exit(1); });
