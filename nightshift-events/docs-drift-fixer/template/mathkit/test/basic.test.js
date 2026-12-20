import { test } from "node:test";
import assert from "node:assert/strict";
import * as mk from "../src/index.js";

test("exports work", () => {
  const names = Object.keys(mk);
  assert.ok(names.length >= 3);
  if (mk.mean) assert.equal(mk.mean([2, 4]), 3);
});
