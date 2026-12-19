import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTechDebtContent } from "./scenarios/techdebt.js";
import { parseDepsOutputs } from "./scenarios/deps.js";
import { parseTap, analyzeRuns } from "./scenarios/flaky.js";
import { filterSafeUpdates } from "./scenarios/depfix.js";
import { evaluateFixDecision } from "./scenarios/flakyfix.js";
import { evaluateTechDebtFixDecision } from "./scenarios/techdebtfix.js";
import type { Finding } from "./detect.js";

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

test("filterSafeUpdates filters safe patch/minor updates and ignores major updates", () => {
  const findings: Finding[] = [
    {
      key: "1",
      title: "Dependency: yaml",
      evidence: "current: 2.8.0, latest: 2.8.1 (patch), vulnerability: none",
      action: "Safe: apply patch/minor update"
    },
    {
      key: "2",
      title: "Dependency: lodash",
      evidence: "current: 4.17.21, latest: 5.0.0 (major), vulnerability: none",
      action: "Risky: major update, review changelog"
    },
    {
      key: "3",
      title: "Dependency: express",
      evidence: "current: 4.18.1, latest: 4.19.0 (minor), vulnerability: none",
      action: "Safe: apply patch/minor update"
    }
  ];
  const safe = filterSafeUpdates(findings);
  assert.equal(safe.length, 2);
  assert.equal(safe[0].pkg, "yaml");
  assert.equal(safe[0].latest, "2.8.1");
  assert.equal(safe[1].pkg, "express");
  assert.equal(safe[1].latest, "4.19.0");
});

test("evaluateFixDecision decides pass or fail correctly", () => {
  const allPassing = Array(10).fill(true);
  assert.equal(evaluateFixDecision(allPassing), true);

  const someFailing = [true, true, false, true, true, true, true, true, true, true];
  assert.equal(evaluateFixDecision(someFailing), false);
});

test("evaluateTechDebtFixDecision decides pass or fail correctly", () => {
  assert.equal(evaluateTechDebtFixDecision(true, true), true);
  assert.equal(evaluateTechDebtFixDecision(true, false), false);
  assert.equal(evaluateTechDebtFixDecision(false, true), false);
  assert.equal(evaluateTechDebtFixDecision(false, false), false);
});
