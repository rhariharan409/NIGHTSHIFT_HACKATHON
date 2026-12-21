import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { docCheck } from "./doccheck.mjs";

test("Windows markdown examples execute and incorrect results fail verification", async t => {
  const repo = await mkdtemp(path.join(tmpdir(), "nightshift-docs-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await cp(new URL("./template/mathkit/", import.meta.url), repo, { recursive: true });
  const readme = path.join(repo, "README.md");
  const markdown = (await readFile(readme, "utf8")).replace(/\r?\n/g, "\r\n");
  await writeFile(readme, markdown);
  const baseline = await docCheck(repo);
  assert.equal(baseline.ok, true);
  assert.ok(baseline.examples >= 2);
  await writeFile(readme, markdown.replace("// => 0.3", "// => 999"));
  const changed = await docCheck(repo);
  assert.ok(changed.problems.some(p => p.kind === "example_wrong" && p.file === "README.md"));
});
