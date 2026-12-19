import { AuditLogger, emitAuditEvent } from "./audit-logger.js";
import * as fs from "node:fs";

async function runTest() {
  console.log("Starting audit logger test and demonstration...");

  const logger = AuditLogger.getInstance(".omega/audit", "audit-events.jsonl");
  const logPath = logger.logFilePathProperty();
  console.log(`Log file path: ${logPath}`);

  // Clear existing log file if present for clean test run
  if (fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, "", "utf8");
  }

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

  // 3. Read back and verify JSONL file contents
  console.log("\nReading back generated JSONL file:");
  if (!fs.existsSync(logPath)) {
    throw new Error(`Log file not found at ${logPath}`);
  }

  const content = fs.readFileSync(logPath, "utf8");
  const lines = content.trim().split("\n").filter(Boolean);

  console.log(`Total events recorded: ${lines.length}`);

  lines.forEach((line, idx) => {
    const parsed = JSON.parse(line);
    console.log(`\nEvent [${idx + 1}]:`);
    console.log(JSON.stringify(parsed, null, 2));

    // Verify properties
    if (!parsed.eventId || !parsed.timestamp || !parsed.executionId) {
      throw new Error(`Event ${idx + 1} missing required base fields.`);
    }

    // Verify secret redaction
    if (parsed.metadata) {
      for (const [k, v] of Object.entries(parsed.metadata)) {
        if (/token|secret|password|auth|credential|api[-_]?key/i.test(k)) {
          if (v !== "[REDACTED]") {
            throw new Error(`Secret not redacted for key '${k}': ${v}`);
          }
        }
      }
    }
  });

  console.log("\nAudit logger test completed successfully with all records verified and secrets redacted!");
}

runTest().catch((err) => {
  console.error("Audit logger test failed:", err);
  process.exit(1);
});
