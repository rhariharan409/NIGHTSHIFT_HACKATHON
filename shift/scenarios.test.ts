import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTechDebtContent } from "./scenarios/techdebt.js";
import { parseDepsOutputs } from "./scenarios/deps.js";
import { parseTap, analyzeRuns } from "./scenarios/flaky.js";

test("parseTechDebtContent parses files correctly", () => {
  const finding = parseTechDebtContent("const x: any = 1;\n// TODO: fix", "test.ts");
  assert.equal(finding.title, "Tech debt: test.ts");
  assert.match(finding.evidence, /2 lines, 1 ': any', 1 TODO\/FIXME/);
  assert.equal(finding.action, "Needs human review");

  const cleanFinding = parseTechDebtContent("const x = 1;", "clean.ts");
  assert.equal(cleanFinding.action, "Safe to auto-fix");
});

test("parseDepsOutputs parses outdated and audit output correctly", () => {
  const outdated = JSON.stringify({
    yaml: { current: "2.8.0", latest: "3.0.0" }
  });
  const audit = JSON.stringify({
    vulnerabilities: {
      yaml: { severity: "high" }
    }
  });
  const findings = parseDepsOutputs(outdated, audit);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].title, "Dependency: yaml");
  assert.equal(findings[0].action, "Risky: major update, review changelog");
});

test("parseTap and analyzeRuns handle TAP output and test stability", () => {
  const tapRun1 = "ok 1 - test a\nnot ok 2 - test b";
  const tapRun2 = "ok 1 - test a\nok 2 - test b";
  const tapRun3 = "ok 1 - test a\nok 2 - test b";

  const r1 = parseTap(tapRun1);
  const r2 = parseTap(tapRun2);
  const r3 = parseTap(tapRun3);

  const findings = analyzeRuns([r1, r2, r3]);
  assert.equal(findings.length, 1);
  assert.match(findings[0].title, /Flaky test: test b/);
  assert.match(findings[0].evidence, /failed 1 of 3 runs/);
});
