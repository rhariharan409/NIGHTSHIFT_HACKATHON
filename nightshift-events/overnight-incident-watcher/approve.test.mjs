import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

test("legacy queues cannot offer unverified drafts for merge", (t) => {
  const runs = join(import.meta.dirname, "runs");
  mkdirSync(runs, { recursive: true });
  const dir = mkdtempSync(join(runs, "20000101-000000-test"));
  t.after(() => rmSync(dir, { recursive: true }));
  const queue = [false, undefined, "false"].map(verified => ({ status: "pending", verified }));
  writeFileSync(join(dir, "approvals.json"), JSON.stringify(queue));
  const result = spawnSync(process.execPath, ["approve.mjs", basename(dir)], {
    cwd: import.meta.dirname, input: "yes\n", encoding: "utf8", timeout: 10000
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/Blocked:/g)?.length, queue.length);
  assert.doesNotMatch(result.stdout, /Approve and merge/);
});
