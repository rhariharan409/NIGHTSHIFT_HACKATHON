import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
const folder =
  "runs/" +
  [
    mode,
    shift,
    selected.length === 1 ? selected[0] : "all",
    values.tirion ? "tirion" : "local",
  ].join("-");
mkdirSync(folder, { recursive: true });
// The OS releases this separate writer lock even after a forced stop.
const lock = new DatabaseSync(folder + "/lock.sqlite");
lock.exec("BEGIN EXCLUSIVE");
const db = new DatabaseSync(folder + "/state.sqlite");
db.exec(
  "CREATE TABLE IF NOT EXISTS steps (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
);
const get = db.prepare("SELECT data FROM steps WHERE id=?");
const save = db.prepare("INSERT OR REPLACE INTO steps VALUES (?,?)");
function read<T>(key: string): T | undefined {
  const row = get.get(key);
  return row && JSON.parse(String(row.data));
}
function log(event: string) {
  const line = new Date().toISOString() + " " + mode + " " + event;
  appendFileSync(folder + "/events.log", line + "\n");
  console.log(line);
}

type Cycle = {
  start: number;
  end: number;
  next: number;
  done: Partial<Record<Source, boolean>>;
};
const now = Date.now();
const cycle: Cycle = read<Cycle>("cycle") ?? {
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
    log("Omega " + collected.tool + " " + collected.runId);
    findings = collected.data;
    save.run(key, JSON.stringify(findings));
    log(source + " collected " + findings.length);
  } else log(source + " resumed");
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
      try {
        const reviewed = await review(source, finding, !!values.tirion);
        log("Omega " + reviewed.tool + " " + reviewed.runId);
        proposal = values.tirion
          ? finding.action + "\n\nTirion review\n" + reviewed.data
          : reviewed.data;
        save.run(id, JSON.stringify(proposal));
        log(source + " reviewed " + id.slice(0, 12));
      } catch {
        proposal =
          "Review unavailable or outside scope. Local guidance follows.\n" +
          finding.action;
        failed = true;
        log(source + " review failed");
      }
    } else log(source + " reused " + id.slice(0, 12));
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

log("shift started");
while (true) {
  if (cycle.next > Date.now()) await wait(cycle.next - Date.now());
  for (const source of selected) {
    if (source in cycle.done) {
      log(source + " already complete");
      continue;
    }
    try {
      cycle.done[source] = await processSource(source);
    } catch {
      cycle.done[source] = false;
      log(source + " unavailable");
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
    log(source + " checkpoint saved");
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
  writeFileSync(folder + "/report.tmp", report + "\n");
  renameSync(folder + "/report.tmp", folder + "/report.md");
  appendFileSync(folder + "/history.md", report + "\n\n---\n\n");
  log("report written " + folder + "/report.md");
  if (Date.now() >= cycle.end) {
    db.prepare("DELETE FROM steps WHERE id='cycle'").run();
    log("shift finished");
    if (Object.values(cycle.done).includes(false)) process.exitCode = 1;
    break;
  }
  cycle.next = Math.min(cycle.end, Date.now() + interval * 1000);
  cycle.done = {};
  save.run("cycle", JSON.stringify(cycle));
}
db.close();
lock.close();
