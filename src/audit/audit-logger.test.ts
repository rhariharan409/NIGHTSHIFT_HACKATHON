import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLogger, emitAuditEvent } from "./audit-logger.js";

test("concurrent audit writes preserve all events and redact sensitive metadata", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "nightshift-audit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logger = AuditLogger.getInstance(dir, "events.jsonl");
  const executionId = "exec-test-123";
  const agentId = "night-shift-agent";

  // 1. Emit single event
  await emitAuditEvent({
    executionId,
    agentId,
    scenario: "Tech Debt Night Crew",
    actionType: "tool_invocation",
    actionName: "search_docs",
    targetPath: "src/main.ts",
    status: "success",
    durationMs: 45,
    evidenceHash: "sha256:abc123xyz",
    metadata: {
      query: "sonarcloud issues",
      apiKey: "secret-token-12345", // should be redacted
      password: "my-super-secret-password" // should be redacted
    }
  });

  // 2. Emit concurrent events to test concurrency and safe sequential queueing
  const concurrentPromises = [
    emitAuditEvent({
      executionId,
      agentId,
      scenario: "Dependency Night Watch",
      actionType: "dependency_check",
      actionName: "npm outdated",
      status: "success",
      durationMs: 1200,
      metadata: { authToken: "bearer-xyz-secret" }
    }),
    emitAuditEvent({
      executionId,
      agentId,
      scenario: "Flaky Test Hunter",
      actionType: "test_run",
      actionName: "npm test",
      status: "failure",
      durationMs: 3400,
      error: new Error("Test timed out after 3000ms")
    })
  ];

  await Promise.all(concurrentPromises);

  const lines = fs.readFileSync(logger.logFilePathProperty(), "utf8").trim().split("\n");
  const records = lines.map(line => JSON.parse(line));
  assert.equal(records.length, 3);
  assert.equal(new Set(records.map(r => r.eventId)).size, 3);
  assert.ok(records.every(r => r.executionId === executionId && r.timestamp));
  assert.equal(records[0].metadata.apiKey, "[REDACTED]");
  assert.equal(records[0].metadata.password, "[REDACTED]");
  assert.equal(records[1].metadata.authToken, "[REDACTED]");
});
