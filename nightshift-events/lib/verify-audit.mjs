#!/usr/bin/env node
// Check a run's audit log: every record's hash must match its contents and
// chain to the record before it. Usage: node verify-audit.mjs [runId] [--json]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export function verifyDesk(moduleUrl) {
  const ROOT = path.dirname(fileURLToPath(moduleUrl));
  const runId = process.argv.slice(2).find((a) => !a.startsWith("--")) || fs.readFileSync(path.join(ROOT, "runs", "LATEST"), "utf8").trim();
  if (!/^\d{8}-\d{6}(?:-[a-z0-9_-]{1,64})?$/i.test(runId)) throw new Error("Invalid run ID");
  const lines = fs.readFileSync(path.join(ROOT, "runs", runId, "audit.jsonl"), "utf8").split("\n").filter(Boolean);

  let prev = "GENESIS", broken = null;
  const byActor = {};
  for (const [i, line] of lines.entries()) {
    const { hash, ...rec } = JSON.parse(line);
    const expected = crypto.createHash("sha256").update(JSON.stringify(rec)).digest("hex");
    if (rec.prev !== prev || hash !== expected || rec.seq !== i + 1) { broken = { record: i + 1, event: rec.event }; break; }
    prev = hash;
    byActor[rec.actor] = (byActor[rec.actor] ?? 0) + 1;
  }
  const first = JSON.parse(lines[0]), last = JSON.parse(lines.at(-1));
  const out = { runId, records: lines.length, intact: !broken, broken, from: first.ts, to: last.ts, lastEvent: last.event, head: prev, byActor };
  if (process.argv.includes("--json")) console.log(JSON.stringify(out));
  else if (broken) console.log(`BROKEN at record ${broken.record} (${broken.event}): the log was changed or truncated here.`);
  else {
    console.log(`OK: run ${runId}, ${lines.length} records, chain intact.`);
    console.log(`From ${first.ts} to ${last.ts} (last event: ${last.event}).`);
    console.log(`Chain head: ${prev}`);
    console.log("Records by actor:", byActor);
  }
  process.exitCode = broken ? 1 : 0;
}
