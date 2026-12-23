import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, renameSync, appendFileSync, existsSync, readFileSync, openSync, writeSync, fsyncSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { collect, review } from "./agents.js";
import { qualityGate, type Source } from "./sources.js";
import type { Finding } from "./detect.js";

const { values } = parseArgs({
  options: {
    live: { type: "boolean" },
    tirion: { type: "boolean" },
    source: { type: "string" },
    minutes: { type: "string" },
    interval: { type: "string" },
    shift: { type: "string" },
  },
});
const live = !!values.live;
const sources: Source[] = ["alerts", "drift", "prs", "techdebt", "deps", "flaky"];
const selected = sources.filter((s) => values.source === undefined || s === values.source);
const duration = Number(values.minutes ?? 0);
const interval = Number(values.interval ?? 300);
const shift = values.shift ?? "default";
if (
  !selected.length ||
  !/^[\w-]+$/.test(shift) ||
  !Number.isFinite(duration) ||
  duration < 0 ||
  !Number.isFinite(interval) ||
  interval < 1 ||
  interval > 86400
)
  throw Error("Invalid shift options");

const mode = live ? "live" : "demo";
// Rebuild a string from a fixed alphabet: every character that reaches a
// path, command argument or URL comes from this constant, and anything else
// is rejected (the value has already been validated above).
function fixedChars(s: string, allowed: string): string {
  let out = "";
  for (const c of s) {
    const i = allowed.indexOf(c);
    if (i < 0) throw Error("Unexpected character");
    out += allowed.charAt(i);
  }
  return out;
}
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const runName = fixedChars([
    mode,
    shift,
    selected.length === 1 ? selected[0] : "all",
    values.tirion ? "tirion" : "local",
  ].join("-"), ALNUM + "_-");
// The run folder must stay inside runs/: resolve it and check before any use.
const runsRoot = resolve("runs");
const folder = resolve(runsRoot, runName);
if (!folder.startsWith(runsRoot + sep)) throw Error("Invalid shift folder");
mkdirSync(folder, { recursive: true });
// The OS releases this separate writer lock even after a forced stop.
const lock = new DatabaseSync(join(folder, "lock.sqlite"));
lock.exec("BEGIN EXCLUSIVE");
const db = new DatabaseSync(join(folder, "state.sqlite"));
db.exec(
  "CREATE TABLE IF NOT EXISTS steps (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
);
const get = db.prepare("SELECT data FROM steps WHERE id=?");
const save = db.prepare("INSERT OR REPLACE INTO steps VALUES (?,?)");
function read<T>(key: string): T | undefined {
  const row = get.get(key);
  return row && JSON.parse(String(row.data));
}
// Hash-chained audit log (audit.jsonl), the same format as the night-shift
// desks: every record carries the hash of the one before, and is fsynced so a
// power cut cannot lose it. A last line torn by an interruption is dropped and
// recorded as audit.repaired; nothing earlier is ever touched.
const runId = runName;
// Windows can briefly lock a file another process is reading (EBUSY/EPERM):
// retry for up to ~2 s instead of crashing the shift.
function retry<T>(fn: () => T): T {
  for (let i = 0; ; i++) {
    try { return fn(); }
    catch (e) {
      if (i >= 40 || !/EBUSY|EPERM|EACCES/.test((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
const auditFile = join(folder, "audit.jsonl");
let seq = 0;
let head = "GENESIS";
let repaired: { dropped_bytes: number; kept_records?: number } | null = null;
if (existsSync(auditFile)) {
  const lines = retry(() => readFileSync(auditFile, "utf8")).split("\n").filter((l) => l.trim());
  const parse = (l: string) => { try { const r = JSON.parse(l); return r.hash && r.seq ? r : null; } catch { return null; } };
  let last = lines.length ? parse(lines[lines.length - 1]) : null;
  if (lines.length && !last) {
    repaired = { dropped_bytes: Buffer.byteLength(lines.pop()!) };
    last = lines.length ? parse(lines[lines.length - 1]) : null;
    if (lines.length && !last) throw Error(auditFile + ": more than the last line is damaged");
    retry(() => writeFileSync(auditFile, lines.length ? lines.join("\n") + "\n" : ""));
    repaired.kept_records = lines.length;
  }
  if (last) { seq = last.seq; head = last.hash; }
}
const auditFd = retry(() => openSync(auditFile, "a"));
function audit(actor: string, event: string, data: Record<string, unknown> = {}, ref: string | null = null) {
  const rec = { seq: ++seq, ts: new Date().toISOString(), run_id: runId, actor, event, ref, data, prev: head };
  head = createHash("sha256").update(JSON.stringify(rec)).digest("hex");
  writeSync(auditFd, JSON.stringify({ ...rec, hash: head }) + "\n");
  fsyncSync(auditFd);
}
if (repaired) audit("desk", "audit.repaired", { ...repaired, note: "last line was cut off by an interruption; dropped so the chain stays intact" });
function log(text: string, event = "shift.note", data: Record<string, unknown> = {}, ref: string | null = null, actor = "desk") {
  const line = new Date().toISOString() + " " + mode + " " + text;
  retry(() => appendFileSync(join(folder, "events.log"), line + "\n"));
  console.log(line);
  audit(actor, event, { text, ...data }, ref);
}

type Cycle = {
  start: number;
  end: number;
  next: number;
  done: Partial<Record<Source, boolean>>;
};
const now = Date.now();
const savedCycle = read<Cycle>("cycle");
const cycle: Cycle = savedCycle ?? {
  start: now,
  end: now + duration * 60000,
  next: now,
  done: {},
};
save.run("cycle", JSON.stringify(cycle));
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const clean = (value: string) =>
  value.replace(/[\u0000-\u001f]/g, " ").replace(/[<>]/g, "");
const markdown = (value: string) =>
  clean(value).replace(/([\\[\]!*_`])/g, "\\$1");
const settings = digest(
  JSON.stringify([
    process.env.SHIFT_REPO,
    process.env.SHIFT_ALERTS,
    process.env.SHIFT_DESIRED,
    process.env.SHIFT_LIVE,
    process.env.SHIFT_CONTEXT,
    process.env.SHIFT_WINDOW_MINUTES,
  ]),
);
async function processSource(source: Source) {
  const key = "pending-" + settings + source;
  let findings = read<Finding[]>(key);
  if (!findings) {
    const collected = await collect(source, live);
    log("Omega " + collected.tool + " " + collected.runId, "omega.result", { tool: collected.tool, omega_run: collected.runId }, source, "omega:" + source);
    findings = collected.data;
    save.run(key, JSON.stringify(findings));
    log(source + " collected " + findings.length, "source.collected", { findings: findings.length, titles: findings.map((f) => f.title) }, source);
  } else log(source + " resumed", "source.resumed", { findings: findings.length, note: "findings saved before the interruption are reused" }, source);
  const lines = ["## " + source];
  let failed = false;
  for (const finding of findings) {
    const id = digest(
      JSON.stringify([
        settings,
        source,
        finding,
        values.tirion ? "diagnostics-v3" : "local",
      ]),
    );
    let proposal = read<string>(id);
    if (!proposal) {
      log(source + " review started " + id.slice(0, 12), "item.started", { review: id.slice(0, 12), title: finding.title, by: values.tirion ? "tirion" : "omega" }, source);
      try {
        const reviewed = await review(source, finding, !!values.tirion);
        log("Omega " + reviewed.tool + " " + reviewed.runId, values.tirion ? "tirion.result" : "omega.result",
          { tool: reviewed.tool, omega_run: reviewed.runId, draft_sha256: digest(String(reviewed.data)), draft: String(reviewed.data).slice(0, 600) }, source, values.tirion ? "tirion" : "omega:" + source);
        proposal = values.tirion
          ? finding.action + "\n\nTirion review\n" + reviewed.data
          : reviewed.data;
        save.run(id, JSON.stringify(proposal));
        log(source + " reviewed " + id.slice(0, 12), "review.saved", { review: id.slice(0, 12) }, source);
      } catch {
        proposal =
          "Review unavailable or outside scope. Local guidance follows.\n" +
          finding.action;
        failed = true;
        log(source + " review failed", "review.failed", { review: id.slice(0, 12), note: "local guidance kept; retried next cycle" }, source);
      }
    } else log(source + " reused " + id.slice(0, 12), "review.reused", { review: id.slice(0, 12), note: "saved review reused, no model call" }, source);
    lines.push(
      "### " + markdown(finding.title),
      markdown(finding.evidence),
      proposal
        .split("\n")
        .map((line) => "    " + clean(line))
        .join("\n"),
    );
  }
  if (!findings.length) lines.push("No findings in this snapshot.");
  save.run("report-" + source, JSON.stringify(lines.join("\n\n")));
  return !failed;
}

audit("desk", "desk.start", { desk: "six-events", pid: process.pid, resumed: !!savedCycle, mode, shift, sources: selected,
  tirion: !!values.tirion, durationMin: duration, intervalSec: interval, deadline: new Date(cycle.end).toISOString() });
if (savedCycle)
  audit("desk", "desk.resumed", { resumed_at: new Date().toISOString(), elapsed_min: Math.round((Date.now() - cycle.start) / 60000),
    remaining_min: Math.round((cycle.end - Date.now()) / 60000), completed_sources: Object.keys(cycle.done),
    interrupted: selected.find((s) => !(s in cycle.done) && read("pending-" + settings + s)) ?? null });
log("shift started", "shift.started");
while (true) {
  if (cycle.next > Date.now()) await wait(cycle.next - Date.now());
  for (const source of selected) {
    if (source in cycle.done) {
      log(source + " already complete", "source.skipped", { note: "finished before the interruption" }, source);
      continue;
    }
    try {
      cycle.done[source] = await processSource(source);
    } catch {
      cycle.done[source] = false;
      log(source + " unavailable", "source.unavailable", {}, source);
      save.run(
        "report-" + source,
        JSON.stringify(
          "## " +
            source +
            "\n\nSource unavailable. Check configuration and input.",
        ),
      );
    }
    db.exec("BEGIN IMMEDIATE");
    db.prepare("DELETE FROM steps WHERE id=?").run(
      "pending-" + settings + source,
    );
    save.run("cycle", JSON.stringify(cycle));
    db.exec("COMMIT");
    log(source + " checkpoint saved", "item.checkpoint", { ok: cycle.done[source], done: Object.keys(cycle.done) }, source);
  }
  const gate = live
    ? await qualityGate().catch(() => "unavailable")
    : "unverified (demo)";
  const report = [
    "# Morning report · " + mode,
    new Date().toISOString(),
    "SonarQube main · " + gate,
    "All proposed changes require human review.",
    ...selected.map((s) => read<string>("report-" + s)),
  ].join("\n\n");
  retry(() => writeFileSync(join(folder, "report.tmp"), report + "\n"));
  retry(() => renameSync(join(folder, "report.tmp"), join(folder, "report.md")));
  retry(() => appendFileSync(join(folder, "history.md"), report + "\n\n---\n\n"));
  log("report written runs/" + runName + "/report.md", "report.written", { report_sha256: digest(report), remaining_min: Math.round((cycle.end - Date.now()) / 60000) });
  if (Date.now() >= cycle.end) {
    db.prepare("DELETE FROM steps WHERE id='cycle'").run();
    log("shift finished", "desk.finish", { ok: !Object.values(cycle.done).includes(false), done: cycle.done });
    writeFileSync(join(folder, "result.json"), JSON.stringify({ desk: "six-events", runId, ok: !Object.values(cycle.done).includes(false), sources: cycle.done }, null, 2));
    if (Object.values(cycle.done).includes(false)) process.exitCode = 1;
    break;
  }
  cycle.next = Math.min(cycle.end, Date.now() + interval * 1000);
  audit("desk", "desk.heartbeat", { cycle_finished: true, next_cycle: new Date(cycle.next).toISOString(), remaining_min: Math.round((cycle.end - Date.now()) / 60000) });
  cycle.done = {};
  save.run("cycle", JSON.stringify(cycle));
}
db.close();
lock.close();
