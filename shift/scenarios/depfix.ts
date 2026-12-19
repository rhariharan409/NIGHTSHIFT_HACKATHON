import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import { deps } from "./deps.js";
import type { Finding } from "../detect.js";
import { emitAuditEvent } from "../../src/audit/audit-logger.js";

const exec = promisify(execFile);

export type SafeUpdate = { pkg: string; latest: string; current: string; updateType: string };

export function filterSafeUpdates(findings: Finding[]): SafeUpdate[] {
  const updates: SafeUpdate[] = [];
  for (const f of findings) {
    if (!f.title.startsWith("Dependency:")) continue;
    const pkg = f.title.replace(/^Dependency:\s*/, "").trim();
    const m = f.evidence.match(/current:\s*([\d\w.-]+),\s*latest:\s*([\d\w.-]+)\s*\((patch|minor|major|none)\)/);
    if (m) {
      const current = m[1];
      const latest = m[2];
      const updateType = m[3];
      if ((updateType === "patch" || updateType === "minor") && f.action.includes("Safe")) {
        updates.push({ pkg, latest, current, updateType });
      }
    }
  }
  return updates;
}

async function runCmd(command: string, args: string[]) {
  const cmd = process.platform === "win32" ? "cmd" : command;
  const fullArgs = process.platform === "win32" ? ["/c", command, ...args] : args;
  return await exec(cmd, fullArgs, { windowsHide: true });
}

export async function applySafeUpdates(dryRun = true): Promise<void> {
  const executionId = crypto.randomUUID();
  try {
    await emitAuditEvent({
      executionId,
      agentId: "depfix",
      actionType: "depfix_start",
      actionName: "applySafeUpdates",
      status: "pending",
      metadata: { dryRun },
    }).catch(() => {});
  } catch {}

  const findings = await deps(true);
  const safe = filterSafeUpdates(findings);

  if (dryRun) {
    console.log("Dry run: safe updates available:", safe);
    try {
      await emitAuditEvent({
        executionId,
        agentId: "depfix",
        actionType: "depfix_dry_run",
        actionName: "applySafeUpdates",
        status: "success",
        metadata: { updates: safe },
      }).catch(() => {});
    } catch {}
    return;
  }

  if (!safe.length) {
    console.log("No safe updates to apply.");
    return;
  }

  try {
    for (const s of safe) {
      console.log(`Installing ${s.pkg}@${s.latest}...`);
      await runCmd("npm", ["install", `${s.pkg}@${s.latest}`]);
    }

    console.log("Running typecheck...");
    await runCmd("npm", ["run", "typecheck"]);

    console.log("Running tests...");
    await runCmd("npm", ["test"]);

    console.log("Committing safe updates...");
    await runCmd("git", ["add", "package.json", "package-lock.json"]);
    await runCmd("git", ["commit", "-m", "chore(deps): safe updates"]);

    try {
      await emitAuditEvent({
        executionId,
        agentId: "depfix",
        actionType: "depfix_apply",
        actionName: "applySafeUpdates",
        status: "success",
        metadata: { updates: safe },
      }).catch(() => {});
    } catch {}
    console.log("Safe updates applied and committed successfully.");
  } catch (err: any) {
    console.error("Safe updates failed or verification failed, rolling back...", err);
    try {
      await runCmd("git", ["checkout", "--", "package.json", "package-lock.json"]);
      await runCmd("npm", ["install"]);
    } catch (rollbackErr) {
      console.error("Rollback failed:", rollbackErr);
    }

    try {
      await emitAuditEvent({
        executionId,
        agentId: "depfix",
        actionType: "depfix_apply",
        actionName: "applySafeUpdates",
        status: "failure",
        error: err,
      }).catch(() => {});
    } catch {}

    throw err;
  }
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("shift/scenarios/depfix.ts")) {
  const apply = process.argv.includes("--apply");
  applySafeUpdates(!apply).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
