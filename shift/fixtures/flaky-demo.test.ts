import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

test("stable calculation test", () => {
  assert.equal(2 + 2, 4);
});

test("flaky counter test", () => {
  const counterFile = path.join(os.tmpdir(), "flaky-counter.json");
  let count = 0;
  try {
    if (fs.existsSync(counterFile)) {
      const data = JSON.parse(fs.readFileSync(counterFile, "utf8"));
      count = data.count ?? 0;
    }
  } catch {}
  count++;
  try {
    fs.writeFileSync(counterFile, JSON.stringify({ count }), "utf8");
  } catch {}

  // Fail on every other run (when count is even)
  const shouldFail = count % 2 === 0;
  assert.equal(shouldFail, false, "Flaky test failed on run " + count);
});
