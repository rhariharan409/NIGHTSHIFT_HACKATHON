#!/usr/bin/env node
// Omega + Tirion usage report for one night-shift session: what each tool did,
// how often, with which models, and how well, from the hash-chained audit logs
// and from Tirion's own session records.
//   node tool-usage.mjs [stamp] [--no-export]
// Writes into audit-logs\<stamp>\:
//   TOOL-USAGE.md        the report (for the evaluator)
//   tool-usage.json      the same numbers, machine-readable (the UI reads it)
//   tirion-sessions\     one redacted, self-contained HTML export per Tirion session
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deskDir, tirion as TIRION_BIN } from "./lib/paths.mjs";

const NS = path.dirname(fileURLToPath(import.meta.url));
const TIRION = TIRION_BIN;
const stamp = process.argv.slice(2).find((a) => !a.startsWith("--")) || fs.readFileSync(path.join(NS, "audit-logs", "CURRENT"), "utf8").trim();
const doExport = !process.argv.includes("--no-export");
const session = path.join(NS, "audit-logs", stamp);
const meta = JSON.parse(fs.readFileSync(path.join(session, "session.json"), "utf8").replace(/^\uFEFF/, ""));
const DESKS = ["issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "six-events"];
const tirion = (args) => { const r = spawnSync(TIRION, args, { encoding: "utf8", windowsHide: true, timeout: 120000, maxBuffer: 64 << 20 }); return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" }; };
const tjson = (args) => { const r = tirion([...args, "--json"]); try { return JSON.parse(r.out).data; } catch { return null; } };
const count = (arr, f) => arr.reduce((m, x) => { const k = f(x); if (k != null) m[k] = (m[k] ?? 0) + 1; return m; }, {});
const sum = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);

function runDir(desk) {
  const runs = path.join(deskDir(desk), "runs");
  const hit = fs.existsSync(runs) ? fs.readdirSync(runs).filter((d) => d.endsWith(`-${meta.tag}`) || d.includes(`-${meta.tag}-`)).sort().at(-1) : null;
  return hit ? path.join(runs, hit) : null;
}
const recsOf = (desk) => { const d = runDir(desk); const f = d && path.join(d, "audit.jsonl"); return f && fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []; };
const all = Object.fromEntries(DESKS.map((d) => [d, recsOf(d)]));

// ---------------- Omega ----------------
const omega = {};
for (const desk of DESKS) {
  const R = all[desk];
  const results = R.filter((r) => r.event === "omega.result");
  const live = results.filter((r) => !r.data.cached);
  omega[desk] = {
    calls: R.filter((r) => r.event === "omega.request").length || results.length,
    answered: results.length,
    answered_live: live.length,
    reused_after_restart: results.filter((r) => r.data.cached).length,
    retried_attempts: R.filter((r) => r.event === "omega.attempt_failed").length,
    gave_up: R.filter((r) => r.event === "omega.gave_up").length,
    by_role: count(results, (r) => r.actor.replace(/^omega:/, "")),
    by_model: count(live, (r) => r.data.model ?? null),
    avg_ms: live.filter((r) => r.data.ms).length ? Math.round(sum(live, (r) => r.data.ms) / live.filter((r) => r.data.ms).length) : null,
    omega_run_ids: results.filter((r) => r.data.omega_run).length,
    tools: count(results, (r) => r.data.tool ?? null),
  };
}

// ---------------- Tirion: what the desks recorded ----------------
const deskTirion = {};
for (const desk of DESKS) {
  const R = all[desk];
  const res = R.filter((r) => r.event === "tirion.result");
  deskTirion[desk] = {
    results: res.length,
    failed_attempts: R.filter((r) => r.event === "tirion.attempt_failed").length,
    sessions: res.map((r) => r.data.session_id).filter(Boolean),
    tool_calls: sum(res, (r) => r.data.tools?.calls), tool_successes: sum(res, (r) => r.data.tools?.successes),
    model_steps: sum(res, (r) => r.data.model_steps), cost_usd: sum(res, (r) => r.data.cost_usd),
    by_model: count(res, (r) => r.data.model ?? null),
    verified_fixes: R.filter((r) => (r.event === "fix.verified" || r.event === "docs.verified") && r.data.verified).length,
    unverified_fixes: R.filter((r) => (r.event === "fix.verified" || r.event === "docs.verified") && !r.data.verified).length,
    commits: R.filter((r) => r.event === "git.commit").length,
    docs_merged: R.filter((r) => r.event === "docs.fix_merged" && r.data.merged).length,
    approvals_queued: R.filter((r) => r.event === "approval.queued").length,
    reviews_drafted: desk === "six-events" ? res.length : undefined,
    reviews_reused: desk === "six-events" ? R.filter((r) => r.event === "review.reused").length : undefined,
  };
}

// ---------------- Tirion: its own session records ----------------
// Desk sessions carry the run folder in their path; six-events sessions are
// matched to that run's tirion.result records by time.
const since = new Date(Date.parse(meta.startedAt) - 60000).toISOString();
const listed = tjson(["sessions", "list", "--all-workspaces", "--since", since]) ?? [];
const deskIds = new Set(DESKS.flatMap((d) => deskTirion[d].sessions));
const sixTimes = all["six-events"].filter((r) => r.event === "tirion.result").map((r) => Date.parse(r.ts));
const ids = new Set(deskIds);
for (const s of listed) {
  const cwd = String(s.cwd ?? "");
  if (cwd.includes(meta.tag)) ids.add(s.id);
  else if (cwd && path.resolve(cwd).toLowerCase() === path.resolve(deskDir("six-events")).toLowerCase()) {
    const end = Date.parse(s.ended_at ?? s.last_activity_at);
    if (sixTimes.some((t) => t - end >= -5000 && t - end <= 240000)) ids.add(s.id);
  }
}
const sessions = [];
for (const id of ids) {
  const txt = tirion(["sessions", "show", id]).out;
  const field = (k) => (txt.match(new RegExp(`^\\s*${k}\\s+(.+)$`, "m")) || [])[1]?.trim() ?? null;
  const ver = (txt.match(/verification=(\w+)/) || [])[1] ?? null;
  const j = tjson(["sessions", "show", id]);
  const m = j?.metadata ?? {};
  sessions.push({ id, desk: DESKS.find((d) => String(m.cwd ?? "").includes(d)) ?? (deskIds.has(id) ? "desk" : "six-events"),
    status: field("status"), model: m.model ?? field("model"), branch: m.branch ?? null, events: Number(field("events")) || null,
    cost: field("cost"), call_pricing: field("call pricing"), resumable: field("resume"), verification: ver,
    started: m.started_at ?? null, ended: m.ended_at ?? null, task: String(m.first_user_task ?? "").split("\n")[0].slice(0, 140) });
}
sessions.sort((a, b) => String(a.started).localeCompare(String(b.started)));
// Tirion's own audit of each session: runaway polling, repeated work, unsettled effects.
const audits = [...ids].map((id) => tjson(["sessions", "audit", id])).filter(Boolean);
const tirionAudit = { scanned: sum(audits, (a) => a.sessions_scanned), with_exact_evidence: sum(audits, (a) => a.sessions_with_exact_evidence),
  critical: sum(audits, (a) => a.critical_findings), high: sum(audits, (a) => a.high_findings), findings: sum(audits, (a) => a.findings?.length) };
const auditLine = `${tirionAudit.scanned} sessions scanned, ${tirionAudit.with_exact_evidence} with exact evidence, ${tirionAudit.critical} critical / ${tirionAudit.high} high findings, ${tirionAudit.findings} findings in total`;
// A session still "running" with a later completed session on the same branch
// was cut off by the pull-the-plug test and redone after the resume.
for (const s of sessions) {
  if (s.status === "running" && s.branch && sessions.some((o) => o !== s && o.branch === s.branch && o.status === "completed" && String(o.started) > String(s.started)))
    s.status = "cut off by pull-plug, redone";
}

// Shareable, redacted HTML of each Tirion session, kept with the audit logs.
let exported = 0;
if (doExport) {
  const dir = path.join(session, "tirion-sessions");
  fs.mkdirSync(dir, { recursive: true });
  for (const s of sessions) {
    const out = path.join(dir, `${s.id}.html`);
    if (fs.existsSync(out) && s.status !== "running") { exported++; continue; }
    if (tirion(["sessions", "export", s.id, "--html", "--theme", "light", "--output", out]).code === 0) exported++;
  }
}

// ---------------- totals + report ----------------
const T = {
  omega_calls: sum(DESKS, (d) => omega[d].answered), omega_live: sum(DESKS, (d) => omega[d].answered_live), omega_reused: sum(DESKS, (d) => omega[d].reused_after_restart),
  omega_gave_up: sum(DESKS, (d) => omega[d].gave_up), omega_roles: [...new Set(DESKS.flatMap((d) => Object.keys(omega[d].by_role)))],
  tirion_sessions: sessions.length, tirion_completed: sessions.filter((s) => s.status === "completed").length, tirion_cut_off: sessions.filter((s) => /pull-plug/.test(s.status)).length,
  tirion_verification_passed: sessions.filter((s) => s.verification === "passed").length,
  tirion_events: sum(sessions, (s) => s.events), tirion_tool_calls: sum(DESKS, (d) => deskTirion[d].tool_calls), tirion_model_steps: sum(DESKS, (d) => deskTirion[d].model_steps),
  tirion_cost_usd: Math.round(sum(sessions, (s) => String(s.cost ?? "").replace(/[^0-9.]/g, "")) * 1e6) / 1e6,
  verified_fixes: sum(DESKS, (d) => deskTirion[d].verified_fixes), commits: sum(DESKS, (d) => deskTirion[d].commits),
  approvals_queued: sum(DESKS, (d) => deskTirion[d].approvals_queued), docs_merged: sum(DESKS, (d) => deskTirion[d].docs_merged),
  html_exports: exported,
};
const report = { stamp, generated: new Date().toISOString(), window_min: meta.minutes, totals: T, omega, tirion: { by_desk: deskTirion, sessions, session_audit: tirionAudit, session_audit_line: auditLine } };
fs.writeFileSync(path.join(session, "tool-usage.json"), JSON.stringify(report, null, 2));

const kv = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(", ") || "-";
const md = [
  `# Omega + Tirion usage - night shift session ${stamp}`, "",
  `Generated ${report.generated} from the hash-chained audit logs and Tirion's own session records.`, "",
  "## At a glance", "",
  `- **Omega**: ${T.omega_calls} agent answers (${T.omega_live} live model calls, ${T.omega_reused} reused after a restart, ${T.omega_gave_up} gave up), across ${T.omega_roles.length} roles: ${T.omega_roles.join(", ")}.`,
  `- **Tirion**: ${T.tirion_sessions} recorded sessions, ${T.tirion_completed} completed${T.tirion_cut_off ? `, ${T.tirion_cut_off} cut off by the pull-the-plug test and redone` : ""}, ${T.tirion_verification_passed} of ${sessions.filter((x) => x.desk !== "six-events").length} code/docs sessions with Tirion's own verification passed (the six-events reviews are read-only drafts, no tools); ${T.tirion_events} session events, ${T.tirion_tool_calls} tool calls, ${T.tirion_model_steps} model steps, estimated cost $${T.tirion_cost_usd}.`,
  `- **Outcomes**: ${T.verified_fixes} fixes/doc updates verified by independent checks (pristine repro + full test suite, or the doc checker), ${T.commits} commits on review branches, ${T.docs_merged} docs updates merged, ${T.approvals_queued} incident fixes waiting for morning approval.`,
  `- **Tirion session audit** (runaway polling, repeated work, unsettled effects): ${auditLine}`,
  `- **Evidence**: ${T.html_exports} redacted HTML exports of the Tirion sessions in \`tirion-sessions/\`.`, "",
  "## How each tool is used", "",
  "| Desk / event | Omega roles | Omega answers (live / reused) | Tirion work | Verified |", "|---|---|---|---|---|",
  ...DESKS.map((d) => `| ${d} | ${kv(omega[d].by_role)} | ${omega[d].answered} (${omega[d].answered_live} / ${omega[d].reused_after_restart}) | ${deskTirion[d].results} session(s), ${deskTirion[d].tool_calls} tool calls, ${deskTirion[d].model_steps} steps${d === "six-events" ? `, ${deskTirion[d].reviews_reused} saved reviews reused` : ""} | ${deskTirion[d].verified_fixes} |`), "",
  "Omega plans and judges: it labels issues, finds duplicates, writes reproductions, analyses incidents and audits docs (desks), and runs the detector and review tools for the six sources. Tirion does the hands-on work in an isolated sandbox repo: edits code or docs on a branch, runs the tests and the reproduction itself, and reports back with a recorded, resumable session. Every Tirion result is then re-checked independently before it is committed.", "",
  "## Tirion sessions", "",
  "| Session | Desk | Branch | Model | Status | Tirion verification | Events | Cost | Task |", "|---|---|---|---|---|---|---|---|---|",
  ...sessions.map((s) => `| \`${s.id}\` | ${s.desk} | ${s.branch ?? "-"} | ${s.model ?? "-"} | ${s.status ?? "-"} | ${s.verification ?? "-"} | ${s.events ?? "-"} | ${s.cost ?? "-"} | ${s.task.replace(/\|/g, "/")} |`), "",
  "## Omega models", "",
  ...DESKS.map((d) => `- ${d}: ${kv(omega[d].by_model)}${omega[d].avg_ms ? ` (average ${omega[d].avg_ms} ms per answer)` : ""}${Object.keys(omega[d].tools).length ? `; tools: ${kv(omega[d].tools)}` : ""}`), "",
].join("\n");
fs.writeFileSync(path.join(session, "TOOL-USAGE.md"), md);
console.log(md.split("\n").slice(0, 12).join("\n"));
