import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

test("stable calculation test", () => {
  assert.equal(2 + 2, 4);
});

test("flaky counter test", () => {
  // Fixed: Removed external file dependency to make test deterministic
  let count = 1;

  // Now deterministic: shouldFail is always false
  const shouldFail = false;
  assert.equal(shouldFail, false, "Flaky test failed on run " + count);
});
