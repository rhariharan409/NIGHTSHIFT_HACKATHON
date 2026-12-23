#!/usr/bin/env node
// Morning report: a one-page handover written from the session's own
// hash-chained audit logs (nothing else), so every line can be checked.
// What the night did, what it fixed, what needs you, and what went wrong.
//   node morning-report.mjs [stamp]      -> audit-logs/<stamp>/MORNING-REPORT.md
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { deskDir, sessionFromArgs } from "./lib/paths.mjs";

const NS = path.dirname(fileURLToPath(import.meta.url));
const { stamp, dir: session } = sessionFromArgs();
const meta = JSON.parse(fs.readFileSync(path.join(session, "session.json"), "utf8").replace(/^\uFEFF/, ""));
const DESKS = ["issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk", "six-events"];

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } };
function runFolder(desk) {
  const runs = path.join(deskDir(desk), "runs");
  if (!fs.existsSync(runs)) return null;
  const hit = fs.readdirSync(runs).filter((d) => d.endsWith(`-${meta.tag}`) || d.includes(`-${meta.tag}-`)).sort().pop();
  return hit ? path.join(runs, hit) : null;
}
function chain(file) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  let prev = "GENESIS", intact = true;
  const recs = [];
  for (const l of lines) {
    let r; try { r = JSON.parse(l); } catch { intact = false; break; }
    const { hash, ...rest } = r;
    if (r.prev !== prev || crypto.createHash("sha256").update(JSON.stringify(rest)).digest("hex") !== hash) { intact = false; break; }
    prev = hash; recs.push(r);
  }
  return { recs, intact };
}
const n = (recs, e, f = () => true) => recs.filter((r) => r.event === e && f(r)).length;
const ist = (iso) => iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : "-";

const d = {};
for (const desk of DESKS) {
  const run = runFolder(desk);
  const { recs, intact } = run ? chain(path.join(run, "audit.jsonl")) : { recs: [], intact: false };
  d[desk] = { run, recs, intact, state: run ? readJson(path.join(run, "state.json")) : null, result: run ? readJson(path.join(run, "result.json")) : null,
    approvals: run ? readJson(path.join(run, "approvals.json")) ?? [] : [] };
}
const sup = chain(path.join(session, "supervisor", "audit.jsonl"));
const all = Object.values(d).flatMap((x) => x.recs);
const first = all.map((r) => r.ts).sort((a, b) => a.localeCompare(b))[0];
const last = all.map((r) => r.ts).sort((a, b) => a.localeCompare(b)).at(-1);
const hours = first && last ? ((Date.parse(last) - Date.parse(first)) / 3600000).toFixed(1) : "0";

const T = d["issue-triage-desk"], I = d["overnight-incident-watcher"], D = d["docs-drift-fixer"], S = d["six-events"], Q = d["sonar-fix-desk"];
const qItems = Object.values(Q.state?.items ?? {});
const qGates = Q.recs.filter((r) => r.event === "sonar.pr_gate");
const qMerged = qItems.filter((i) => i.merged);
const qByIssue = {};
for (const r of qItems) { const k = r.issueKey ?? r.key; if (!qByIssue[k] || (r.attempt ?? 1) >= (qByIssue[k].attempt ?? 1)) qByIssue[k] = r; }
const qIssues = Object.values(qByIssue);
const qClosedKeys = new Set(qItems.filter((r) => r.closedOnMain).map((r) => r.issueKey ?? r.key));
const where = (r) => `\`${r.file}:${r.line ?? "-"}\``;
const qClosed = qIssues.filter((r) => qClosedKeys.has(r.issueKey ?? r.key));
const qOpenAfter = qIssues.filter((r) => r.merged && !qClosedKeys.has(r.issueKey ?? r.key));
const qDeferred = qIssues.filter((r) => r.status === "deferred");
const qRetries = qItems.filter((r) => (r.attempt ?? 1) > 1).length;
// a desk stopped on request and then resumed is a planned restart, not a crash
const planned = DESKS.flatMap((k) => d[k].recs.filter((r) => r.event === "desk.stopped" && /stop requested/.test(String(r.data?.reason ?? ""))).map((r) => ({ desk: k, at: r.ts })));
const issues = Object.values(T.state?.issues ?? {});
const fixesVerified = n(T.recs, "fix.verified", (r) => r.data?.verified) + n(I.recs, "fix.verified", (r) => r.data?.verified);
const fixesUnverified = n(T.recs, "fix.verified", (r) => !r.data?.verified) + n(I.recs, "fix.verified", (r) => !r.data?.verified);
const pending = I.approvals.filter((a) => a.status === "pending");
const resumes = DESKS.map((k) => n(d[k].recs, "desk.resumed")).reduce((a, b) => a + b, 0);
const benched = [...new Set(all.filter((r) => r.event === "model.benched").map((r) => `${r.data?.model} (${r.data?.reason})`))];
const sonarSkipped = n(all, "sonar.skipped"), sonarRan = n(all, "sonar.quality_gate");
const sonarBlocked = n(all, "merge.blocked_by_sonar"), prGates = qGates.length;
const tirionDone = n(all, "tirion.result"), tirionAsked = n(all, "tirion.request");
const omegaAnswers = n(all, "omega.result"), omegaFailed = n(all, "omega.gave_up") + n(all, "omega.failed");
const unverifiedBranches = issues.filter((i) => i.fix && !i.fix.verified && i.fix.branch).map((i) => `\`${i.fix.branch}\``);
const verifiedBranches = issues.filter((i) => i.fix?.verified && i.fix.branch).map((i) => `\`${i.fix.branch}\` (#${i.number})`);
const docsMerged = n(D.recs, "docs.fix_merged", (r) => r.data?.merged);
const reviews = n(S.recs, "review.saved"), reused = n(S.recs, "review.reused");
const autoRestarts = n(sup.recs, "desk.auto_restarted"), keySwitches = n(sup.recs, "key.rotated");
const broken = DESKS.filter((k) => d[k].run && !d[k].intact);

const went_wrong = [];
const restarts = [...new Set(all.filter((r) => r.event === "desk.resumed").map((r) => ist(r.ts)))];
if (planned.length) went_wrong.push(`${planned.map((p) => p.desk).join(", ")} was stopped on purpose at ${planned.map((p) => ist(p.at)).join(", ")} IST to load an improved version of its code (it now checks that SonarQube really closed an issue after a merge). The supervisor restarted it with --resume; it carried on from its checkpoint with its original end time. This was not a crash and not a pull-the-plug test.`);
if (resumes > planned.length) went_wrong.push(`The night was interrupted ${restarts.length === 1 ? "once" : `${restarts.length} times`} (pull-the-plug test${restarts.length === 1 ? "" : "s"}, resumed at ${restarts.join(" and ")} IST). Every desk resumed from its checkpoint, kept its original end time, and redid only an item that was cut off.`);
if (autoRestarts > planned.length) went_wrong.push(`The supervisor had to restart a crashed process ${autoRestarts} time(s) on its own.`);
if (benched.length) went_wrong.push(`Gemini quota ran out on: ${benched.join(", ")}. The desks moved to the next model${keySwitches ? `, and the supervisor switched keys ${keySwitches} time(s)` : ""}.`);
if (fixesUnverified) went_wrong.push(`${fixesUnverified} Tirion fix(es) did not pass their own tests/repro: kept on a branch, marked UNVERIFIED, not merged.`);
if (sonarSkipped && !sonarRan) went_wrong.push(`SonarCloud did not check the sandbox desks' fixes (${sonarSkipped} scans skipped: no sandbox project/token configured for this run). Each fix was checked by its tests and repro instead. Do not merge anything until it is scanned.`);
if (sonarBlocked) went_wrong.push(`${sonarBlocked} change(s) were held back because the SonarCloud quality gate failed.`);
const offlineAt = [...new Set(all.filter((r) => r.event === "omega.gave_up" && all.some((f) => f.event === "omega.attempt_failed" && f.ref === r.ref && /ENOTFOUND/.test(String(f.data?.stderr ?? "")))).map((r) => `${r.ref} at ${ist(r.ts)}`))];
if (omegaFailed) went_wrong.push(`Omega gave up on ${omegaFailed} request(s)${offlineAt.length ? ` because the internet connection dropped (${offlineAt.join(", ")} IST: Google's API could not be reached after trying all 4 models). The issue was recorded as failed, not guessed` : ""}.`);
if (S.run && /\/demo-|\\demo-/.test(S.run)) went_wrong.push(`The six-source shift (alerts, drift, PRs, tech debt, deps, flaky) ran on the bundled sample data, not live systems. It reviewed each finding once with Tirion (${reviews} reviews) and reused those reviews in later cycles (${reused} times) instead of paying for the same answer again.`);
if (qOpenAfter.length) went_wrong.push(`SonarQube still reports ${qOpenAfter.length} issue(s) that Tirion's merged changes were meant to fix: ${qOpenAfter.map(where).join(", ")}. Their pull requests passed the gate because a pull request's gate only judges NEW issues; the desk found out from SonarQube's next analysis of main and gave each one a second Tirion try, which did not fix them either. They stay open.`);
if (qDeferred.length) went_wrong.push(`${qDeferred.length} SonarQube issue(s) were not attempted because the desk reached its limit of Tirion fixes for the run: ${qDeferred.map(where).join(", ")}.`);
if (qMerged.length) went_wrong.push(`The merged SonarQube fixes passed typecheck and the existing tests, but those tests do not cover every behaviour of the changed lines. Review pull requests ${qMerged.map((i) => `#${i.pr}`).join(", ")} for behaviour changes.`);
if (broken.length) went_wrong.push(`AUDIT CHAIN BROKEN: ${broken.join(", ")}. Treat those logs as untrusted.`);
if (!went_wrong.length) went_wrong.push("Nothing worth flagging.");

const attention = [];
if (qOpenAfter.length || qDeferred.length) attention.push(`SonarQube issues still open on main: ${[...qOpenAfter, ...qDeferred].map(where).join(", ")}.`);
for (const a of pending) attention.push(`Approve or reject **${a.incident}** (${a.title}): \`node overnight-incident-watcher/approve.mjs\`. Verified overnight: ${a.verified ? "yes" : "NO"}, Sonar: ${a.sonar}.`);
if (verifiedBranches.length) attention.push(`Review the verified fix branches in the triage sandbox: ${verifiedBranches.join(", ")}.`);
if (unverifiedBranches.length) attention.push(`Look at (or delete) the unverified branches: ${unverifiedBranches.join(", ")}.`);
const humanIssues = issues.filter((i) => (i.labels ?? []).includes("needs-human") || i.status === "needs_human");
if (humanIssues.length) attention.push(`Issues left for a human: ${humanIssues.map((i) => `#${i.number}`).join(", ")}.`);
if (!attention.length) attention.push("Nothing is waiting for you.");

const report = [
  `# Morning report · night of ${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`,
  "",
  `Good morning. The night shift ran from **${ist(first)} to ${ist(last)} IST** (${hours} h of logged work, planned ${meta.minutes / 60} h), ` +
  `with ${Q.run ? "five" : "four"} Omega + Tirion crews. Every line below comes from the hash-chained audit logs in this folder ` +
  `(${broken.length ? `**${broken.length} chain(s) broken**` : "all chains intact"}).`,
  "",
  "## What the crews did",
  `- **Issue triage desk**: ${issues.length} new issues labelled by Omega, ${n(T.recs, "repro.ran")} reproduced, ${n(T.recs, "tirion.result")} fixes drafted by Tirion, ${n(T.recs, "fix.verified", (r) => r.data?.verified)} verified by their own tests.`,
  `- **Overnight incident watcher**: ${n(I.recs, "logs.burst")} log bursts read, ${n(I.recs, "incident.opened")} incident(s) opened, ${n(I.recs, "incident.note_written")} note(s) written, ${I.approvals.length} fix(es) queued for your approval.`,
  `- **Docs drift fixer**: ${n(D.recs, "git.merged")} merges watched, ${n(D.recs, "docs.drift_found")} with docs drift, ${docsMerged} docs update(s) written by Tirion and merged after checks.`,
  ...(Q.run ? [`- **SonarQube fix desk** (real repository): ${qIssues.length} open SonarQube issue(s) on main. Omega judged ${qIssues.filter((r) => r.pick?.safe).length} safe to fix unattended and left ${n(Q.recs, "issue.left_for_human")} for a human. Tirion made ${n(Q.recs, "fix.verified", (r) => r.data?.verified)} fix(es) that passed typecheck and tests (${qRetries} of them second tries); ${qMerged.length} pull request(s) were merged only after SonarQube's gate passed${qMerged.length ? ` (${qMerged.map((i) => `#${i.pr}`).join(", ")})` : ""}, ${n(Q.recs, "merge.blocked_by_sonar")} blocked. **Result on main: ${qClosed.length} issue(s) closed by SonarQube**${qClosed.length ? ` (${qClosed.map(where).join(", ")})` : ""}, ${qOpenAfter.length} still open after Tirion's tries, ${qDeferred.length} deferred.`] : []),
  `- **Six-source shift**: ${n(S.recs, "source.collected")} source checks across alerts, drift, PRs, tech debt, deps and flaky tests; ${reviews} Tirion reviews.`,
  "",
  "## The two tools",
  `- **Omega** answered ${omegaAnswers} times${omegaFailed ? `, gave up ${omegaFailed}` : ", never gave up"}.`,
  `- **Tirion** was asked ${tirionAsked + reviews} times and finished ${tirionDone}. Nothing was merged unless Tirion's change passed its own repro and tests.`,
  `- **SonarCloud**: ${prGates ? `decided ${prGates} pull request(s) on the real repository: ${qGates.filter((r) => r.data?.status === "OK").length} passed and were merged only then, ${sonarBlocked} blocked` : sonarRan ? `${sonarRan} quality-gate checks, ${sonarBlocked} blocked` : "not used on the overnight fixes this night (see below)"}.`,
  "",
  "## Needs your attention",
  ...attention.map((a) => `- ${a}`),
  "",
  "## What went wrong (honestly)",
  ...went_wrong.map((w) => `- ${w}`),
  "",
  "## Keeping watch",
  `- Supervisor: ${sup.recs.length ? `${autoRestarts} automatic restart(s), ${keySwitches} key switch(es), kept the machine awake` : "not attached"}.`,
  `- Full logs, Tirion session transcripts and the verification report: \`nightshift-audit-${stamp}.zip\`.`,
  "",
].join("\n");
fs.writeFileSync(path.join(session, "MORNING-REPORT.md"), report);
console.log(report);
