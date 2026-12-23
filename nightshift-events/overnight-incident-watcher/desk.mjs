#!/usr/bin/env node
// Overnight incident watcher: Omega reads the service's logs and writes a short
// note on what went wrong; Tirion drafts a fix, SonarCloud checks it, and the
// draft waits in the approval queue for the morning (approve.ps1).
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
const SANDBOX = path.join(RUN, "orderapi");
const LOG = path.join(RUN, "logs", "orderapi.log");
const NOTES = path.join(RUN, "notes");
const git = core.gitIn(SANDBOX);
const audit = core.createAudit(path.join(RUN, "audit.jsonl"), runId);
const pool = core.createModelPool(audit, path.join(RUN, "model-bench.json"));
const sonar = core.sonarSettings(config);
const state = { desk: "overnight-incident-watcher", runId, startedAt: nowIso(), logOffset: 0, logLines: 0, errorLines: 0, incidents: {}, fixesUsed: 0, costUsdMicros: 0, lastBurstDone: null, loop: {} };
const approvals = [];
if (resumed) core.loadState(RUN, state, { "approvals.json": approvals });
const saveState = () => {
  writeText(path.join(RUN, "state.json"), JSON.stringify(state, null, 2));
  writeText(path.join(RUN, "approvals.json"), JSON.stringify(approvals, null, 2));
};

const sourceBundle = () => ["src/server.js", "src/shipping.js", "src/pricing.js", "src/payments.js"]
  .map((f) => `--- ${f} ---\n${fs.readFileSync(path.join(SANDBOX, f), "utf8")}`).join("\n");

function signatureOf(line) {
  const frame = (line.error?.stack ?? "").split("\n").find((l) => /^\s*at /.test(l)) ?? "";
  const where = (frame.match(/\(?(\.?\/?src\/[^):]+)/) || [])[1] ?? frame.trim();
  const msg = String(line.error?.message ?? line.msg).replace(/\d+/g, "N");
  return `${line.error?.name ?? "Error"}: ${msg} @ ${where}`;
}

function readNewLogLines() {
  const buf = fs.readFileSync(LOG);
  const text = buf.subarray(state.logOffset).toString("utf8");
  state.logOffset = buf.length;
  return text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function noteMarkdown(inc) {
  const a = inc.analysis ?? {};
  return [
    `# ${inc.id}: ${a.title ?? inc.signature}`, ``,
    `- First seen: ${inc.firstSeen} · last seen: ${inc.lastSeen} · occurrences: ${inc.count}`,
    `- Severity: ${a.severity ?? "?"} · code fixable: ${a.code_fixable ? "yes" : "no"} · suspect file: ${a.suspect_file ?? "-"}`,
    `- Signature: \`${inc.signature}\``, ``,
    `**What happened.** ${a.what_happened ?? "Analysis unavailable (see audit log)."}`, ``,
    `**Impact.** ${a.impact ?? "-"}`, ``,
    `**Likely cause.** ${a.likely_cause ?? "-"}`, ``,
    `**Next steps.**`, ...(a.next_steps ?? []).map((s) => `- ${s}`), ``,
    `**Overnight action.** ${inc.action}`,
    inc.fix ? `\nDraft fix: branch \`${inc.fix.branch}\` (${inc.fix.status}), Tirion session ${inc.fix.tirion_session ?? "-"}, Sonar: ${inc.fix.sonar?.status ?? "-"}.` : "",
    ``, `Sample log line:`, "```json", JSON.stringify(inc.sample, null, 2), "```", ``,
  ].join("\n");
}

function fixPrompt(inc) {
  const a = inc.analysis;
  return [
    `You are drafting a fix for production incident ${inc.id} in this repository (orderapi, a JavaScript ES-module order service; money is integer cents).`, ``,
    `Error signature: ${inc.signature} (seen ${inc.count} times overnight)`,
    `What happened: ${a.what_happened}`, `Likely cause: ${a.likely_cause}`, `Suspect file: ${a.suspect_file}`, ``,
    `A reproduction at .repro/${inc.id}.mjs fails today and must pass after your fix. Run it with: node .repro/${inc.id}.mjs`,
    `Rules:`,
    `- Make the smallest correct change in src/, matching the behaviour the source comments document.`,
    `- Do not edit .repro/ or the existing tests. You may add one regression test file under test/.`,
    `- Run \`node --test\` and the reproduction to confirm both pass.`,
    `- Do not run git, do not commit, and do not use the network.`,
    `Finish with a two-sentence summary for the engineer who will approve this in the morning.`,
  ].join("\n");
}

async function draftFix(inc, pristine, dir, deadline) {
  const ref = inc.id, branch = `incident/${inc.id}`;
  if (state.fixesUsed >= config.tirion.maxFixesPerRun || !core.fixBudgetSeconds(config, deadline)) {
    audit("desk", "fix.deferred", { reason: state.fixesUsed >= config.tirion.maxFixesPerRun ? "maxFixesPerRun reached" : "not enough time left" }, ref);
    return null;
  }
  state.fixesUsed++;
  await git(["checkout", "-q", "-B", branch, "main"]);
  audit("desk", "git.branch_created", { branch, base: "main" }, ref);
  const reset = async () => { await git(["checkout", "-q", "--", "."]); await git(["clean", "-q", "-fd", "--", "src", "test"]); };
  const result = await core.tirionCall({ config, audit, pool, cwd: SANDBOX, prompt: fixPrompt(inc), ref, artifactsDir: dir, reset, deadline });
  const fix = { branch, status: "failed", tirion_session: result?.session_id ?? null, model: result?.model ?? null };
  if (result) { state.costUsdMicros += result.usd; fix.cost_usd = result.usd / 1e6; fix.summary = result.final_text; }

  const verifyFile = path.join(SANDBOX, ".repro", `verify-${inc.id}.mjs`);
  fs.copyFileSync(pristine, verifyFile);
  const repro = await core.runFenced(SANDBOX, verifyFile, config.repro.timeoutSeconds);
  const tests = await core.run(process.execPath, ["--test"], { cwd: SANDBOX, timeoutMs: 120000 });
  const changed = await core.changedFiles(git);
  const outside = changed.filter((f) => !/^(src|test)\//.test(f) && !f.startsWith(".tirion"));
  await git(["add", "-A", "--", "src", "test"]);
  const diff = (await git(["diff", "--cached"])).stdout;
  writeText(path.join(dir, "fix.patch"), diff);
  fix.verified = !!result && repro.code === 0 && tests.code === 0 && !!diff && outside.length === 0;
  audit("desk", "fix.verified", { verified: fix.verified, repro_exit: repro.code, tests_exit: tests.code, files_changed: changed, files_outside_scope: outside, diff_sha256: sha256(diff) }, ref);
  if (diff) {
    await git(["commit", "-q", "-m", `${fix.verified ? "Draft fix" : "UNVERIFIED draft"} for ${inc.id}: ${inc.analysis.title}\n\nDrafted overnight by Tirion (${fix.model}, session ${fix.tirion_session}). Run ${runId}. Needs approval.`]);
    fix.commit = (await git(["rev-parse", "HEAD"])).stdout.trim();
    fix.status = fix.verified ? "verified" : "unverified";
    audit("desk", "git.commit", { branch, commit: fix.commit, verified: fix.verified }, ref);
    fix.sonar = await core.sonarScan({ sonar, audit, cwd: SANDBOX, ref, artifactsDir: dir, version: `${runId}-${inc.id}` });
    if (fix.verified) {
      approvals.push({ incident: inc.id, title: inc.analysis.title, branch, commit: fix.commit, verified: fix.verified, sonar: fix.sonar?.status ?? "-",
        note: path.join(NOTES, `${inc.id}.md`), patch: path.join(dir, "fix.patch"), summary: fix.summary, status: "pending" });
    }
    audit("desk", fix.verified ? "approval.queued" : "approval.blocked_by_verification", { branch, commit: fix.commit, verified: fix.verified }, ref);
  } else {
    fix.status = result ? "no_changes" : "failed";
    audit("desk", "fix.no_changes", { branch, tirion_completed: !!result }, ref);
  }
  await git(["checkout", "-q", "-f", "main"]);
  await git(["clean", "-q", "-fd", "--", "src", "test"]);
  if (!diff) await git(["branch", "-q", "-D", branch]);
  return fix;
}

async function openIncident(signature, lines, deadline) {
  const id = `INC-${String(Object.keys(state.incidents).length + 1).padStart(3, "0")}`;
  const inc = (state.incidents[signature] = { id, signature, count: lines.length, firstSeen: lines[0].ts, lastSeen: lines.at(-1).ts, sample: lines[0], status: "open", action: "" });
  const dir = path.join(ARTIFACTS, id);
  audit("watcher", "incident.opened", { signature, occurrences: lines.length, request_ids: lines.map((l) => l.request_id).slice(0, 10) }, id);

  const input = `INCIDENT ${id}\nSignature: ${signature}\nOccurrences in this window: ${lines.length}\n\nSAMPLE LOG LINES:\n${lines.slice(0, 3).map((l) => JSON.stringify(l)).join("\n")}\n\nSERVICE SOURCE:\n${sourceBundle()}`;
  const a = await core.omegaCall({ config, audit, pool, specPath: path.join(ROOT, "omega", "analyst.agent.json"), input, role: "analyst", ref: id, cwd: OMEGA_WORK });
  inc.analysis = a;
  if (!a) { inc.status = "analysis_failed"; inc.action = "Omega could not analyse it overnight; see the audit log."; }
  else if (!a.code_fixable || !a.repro_script) { inc.status = "needs_human"; inc.action = "Not a code fix in this repository: left for a human, see next steps."; }
  else {
    const pristine = path.join(dir, "repro.mjs");
    writeText(pristine, a.repro_script);
    if (core.FORBIDDEN.test(a.repro_script)) {
      inc.status = "repro_refused"; inc.action = "The reproduction used a forbidden API, so it was not run.";
      audit("desk", "repro.refused", { script_sha256: sha256(a.repro_script) }, id);
    } else {
      const file = path.join(SANDBOX, ".repro", `${id}.mjs`);
      fs.copyFileSync(pristine, file);
      const r = await core.runFenced(SANDBOX, file, config.repro.timeoutSeconds);
      const outcome = core.classifyRepro(r);
      audit("desk", "repro.ran", { outcome, exit_code: r.code, ms: r.ms, script_sha256: sha256(a.repro_script), stderr: clip(r.stderr, 600) }, id);
      if (outcome !== "reproduced") { inc.status = `repro_${outcome}`; inc.action = `Reproduction was ${outcome.replace("_", " ")}, so no fix was drafted.`; }
      else {
        inc.fix = await draftFix(inc, pristine, dir, deadline);
        inc.status = inc.fix ? `fix_${inc.fix.status}` : "fix_deferred";
        inc.action = !inc.fix ? "Reproduced; fix deferred (budget or time)." :
          inc.fix.status === "verified" ? "Reproduced; Tirion drafted a fix that passes the reproduction and the tests. Waiting for your approval." :
          inc.fix.status === "unverified" ? "Verification failed. The draft is blocked until it passes verification." :
          "Reproduced; Tirion could not produce a fix.";
      }
    }
  }
  writeText(path.join(NOTES, `${id}.md`), noteMarkdown(inc));
  audit("watcher", "incident.note_written", { status: inc.status, title: a?.title ?? null, severity: a?.severity ?? null, code_fixable: a?.code_fixable ?? null, note: `notes/${id}.md` }, id);
}

async function onBurst(burst, { deadline }) {
  const burstFile = path.join(ARTIFACTS, "bursts", `${burst.id}.json`);
  writeText(burstFile, JSON.stringify(burst));
  const sim = await core.run(process.execPath, [path.join(ROOT, "logsim.mjs"), SANDBOX, burstFile, LOG], { timeoutMs: 60000 });
  audit("logs(sim)", "logs.burst", { burst: burst.id, label: burst.label, result: core.extractJson(sim.stdout), exit_code: sim.code, stderr: clip(sim.stderr, 400) }, burst.id);

  const lines = readNewLogLines();
  const errors = lines.filter((l) => l.level === "ERROR");
  state.logLines += lines.length; state.errorLines += errors.length;
  const groups = {};
  for (const l of errors) (groups[signatureOf(l)] ??= []).push(l);
  audit("watcher", "logs.scanned", { new_lines: lines.length, errors: errors.length, warnings: lines.filter((l) => l.level === "WARN").length, signatures: Object.keys(groups) }, burst.id);

  for (const [sig, group] of Object.entries(groups)) {
    const known = state.incidents[sig];
    if (known) {
      known.count += group.length; known.lastSeen = group.at(-1).ts;
      writeText(path.join(NOTES, `${known.id}.md`), noteMarkdown(known));
      audit("watcher", "incident.recurred", { signature: sig, new_occurrences: group.length, total: known.count }, known.id);
    } else {
      await openIncident(sig, group, deadline);
    }
  }
  state.lastBurstDone = burst.id;
  saveState(); writeReport();
}

function writeReport(final = false) {
  const { seq, head } = audit.info();
  const rows = Object.values(state.incidents).map((i) =>
    `| ${i.id} | ${(i.analysis?.title ?? i.signature).replace(/\|/g, "/")} | ${i.count} | ${i.analysis?.severity ?? "-"} | ${i.status} | ${i.fix ? `\`${i.fix.branch}\`` : "-"} | ${i.fix?.sonar?.status ?? "-"} |`);
  writeText(path.join(RUN, "report.md"), [
    `# Overnight incident watcher - run ${runId}${final ? "" : " (in progress)"}`, ``,
    `- Started: ${state.startedAt}${final ? ` - finished: ${nowIso()}` : ""}`,
    `- Log lines read: ${state.logLines} (errors: ${state.errorLines}) · incidents: ${Object.keys(state.incidents).length} · Tirion cost: $${(state.costUsdMicros / 1e6).toFixed(4)}`,
    `- Waiting for your approval: ${approvals.filter((a) => a.status === "pending").length} (run \`approve.ps1\`)`,
    `- SonarCloud: ${sonar.token && sonar.projectKey ? `${sonar.organization}/${sonar.projectKey}` : "not configured - scans skipped"}`,
    `- Audit log: audit.jsonl, ${seq} records, chain head ${head.slice(0, 16)} · notes in notes/`, ``,
    `| Incident | Title | Occurrences | Severity | Status | Draft fix | Sonar |`, `|---|---|---|---|---|---|---|`, ...rows, ``,
  ].join("\n"));
}

async function main() {
  const feed = readJson(path.join(ROOT, "feed", "bursts.json"));
  core.fitFeed(args, feed);
  const omegaVer = await core.run(process.execPath, [config.omega.launcher, "--version"], { timeoutMs: 30000 });
  const tirionVer = await core.run(config.tirion.exe, ["--version"], { timeoutMs: 30000 });
  audit("desk", "desk.start", { desk: "overnight-incident-watcher", pid: process.pid, resumed, ...args, feed_items: feed.length,
    omega: omegaVer.stdout.trim(), omega_models: config.omega.models, tirion: tirionVer.stdout.trim(), tirion_models: config.tirion.models,
    sonar: { host: sonar.hostUrl, project: sonar.projectKey || null, token_present: !!sonar.token }, logs: "simulated orderapi traffic" });
  const { baseline, reused } = await core.ensureSandbox(path.join(ROOT, "template", "orderapi"), SANDBOX, resumed);
  if (!reused || !fs.existsSync(LOG)) { writeText(LOG, ""); state.logOffset = 0; }
  fs.mkdirSync(NOTES, { recursive: true });
  audit("desk", "desk.sandbox_ready", { path: SANDBOX, baseline_commit: baseline, log: LOG, reused, log_offset: state.logOffset });
  saveState(); writeReport();
  await core.feedLoop({ root: ROOT, feed, audit, label: "id", durationMin: args.durationMin, scale: args.scale, maxItems: args.maxItems,
    exitWhenIdle: args.exitWhenIdle, heartbeatMin: args.heartbeatMin, pollSec: args.pollSec, handle: onBurst,
    heartbeat: () => ({ incidents: Object.keys(state.incidents).length, awaiting_approval: approvals.length, tirion_cost_usd: state.costUsdMicros / 1e6 }),
    onStop: async () => { saveState(); writeReport(true); },
    checkpoint: state.loop, save: saveState,
    // A burst cut off mid-way: if it had finished, keep it. Otherwise cut the
    // log back to where we had read it, drop the branches of incidents opened
    // during that burst, put the sandbox back on main, and replay the burst.
    onInterrupted: async (id) => {
      if (state.lastBurstDone === id) return { alreadyDone: true };
      const size = fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;
      if (size > state.logOffset) fs.truncateSync(LOG, state.logOffset);
      const known = Object.keys(state.incidents).length;
      const stray = (await git(["branch", "--list", "incident/*", "--format=%(refname:short)"])).stdout.split("\n").map((b) => b.trim())
        .filter((b) => b && Number(b.replace(/\D/g, "")) > known);
      const r = await core.recoverSandbox(git, { branches: stray, cleanPaths: ["src", "test"] });
      return { ...r, log_truncated_bytes: Math.max(0, size - state.logOffset) };
    } });
  audit("desk", "desk.finish", { incidents: Object.keys(state.incidents).length, awaiting_approval: approvals.length, tirion_cost_usd: state.costUsdMicros / 1e6 });
  saveState(); writeReport(true);
  const incs = Object.values(state.incidents);
  writeText(path.join(RUN, "result.json"), JSON.stringify({ desk: "overnight-incident-watcher", runId, ok: incs.length > 0 && incs.every((i) => i.status !== "analysis_failed"), incidents: incs.length, awaiting_approval: approvals.length }, null, 2));
}

main().catch((e) => { audit("desk", "desk.crashed", { error: String(e.stack || e) }); writeReport(true); process.exit(1); });
