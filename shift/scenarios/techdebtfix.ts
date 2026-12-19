import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join, relative } from "node:path";
import crypto from "node:crypto";
import { techDebt } from "./techdebt.js";
import { emitAuditEvent } from "../../src/audit/audit-logger.js";

const exec = promisify(execFile);

export function evaluateTechDebtFixDecision(typecheckPassed: boolean, testsPassed: boolean): boolean {
  return typecheckPassed && testsPassed;
}

async function runCmd(command: string, args: string[]) {
  const cmd = process.platform === "win32" ? "cmd" : command;
  const fullArgs = process.platform === "win32" ? ["/c", command, ...args] : args;
  return await exec(cmd, fullArgs, { windowsHide: true });
}

export async function fixTechDebt(file: string, dryRun = true): Promise<void> {
  const executionId = crypto.randomUUID();
  try {
    await emitAuditEvent({
      executionId,
      agentId: "techdebtfix",
      actionType: "techdebtfix_start",
      actionName: "fixTechDebt",
      status: "pending",
      metadata: { file, dryRun },
    }).catch(() => {});
  } catch {}

  const findings = await techDebt(true);
  const normalizedTarget = relative(process.cwd(), file).replaceAll("\\", "/");
  const finding = findings.find((f) => {
    return f.title.includes(normalizedTarget) && f.action === "Safe to auto-fix";
  });

  if (!finding) {
    console.log("No safe-to-auto-fix tech debt finding found for", file);
    return;
  }

  if (dryRun) {
    console.log("Dry run: finding to fix:", finding);
    try {
      await emitAuditEvent({
        executionId,
        agentId: "techdebtfix",
        actionType: "techdebtfix_dry_run",
        actionName: "fixTechDebt",
        status: "success",
        metadata: { finding },
      }).catch(() => {});
    } catch {}
    return;
  }

  console.log(`Saving in-memory backup of ${file}...`);
  const fileContentOriginal = readFileSync(file, "utf8");

  console.log(`Calling Tirion to fix tech debt in ${file}...`);
  const settingsContent = `[permissions]\nallow = [\n  "Edit(${file})",\n  "Read(*)",\n  "Search(*)"\n]\n`;
  writeFileSync("tirion-settings.toml", settingsContent, "utf8");

  const executable =
    process.env.TIRION_BIN ||
    (process.platform === "win32"
      ? join(process.env.LOCALAPPDATA!, "Programs", "tirion", "tirion.exe")
      : "tirion");
  const env = { ...process.env };
  const provider: string[] = [];
  if (
    env.GEMINI_API_KEY &&
    !env.TIRION_HOME &&
    !env.TIRION_BUILD_PROVIDER_PROFILE
  ) {
    env.TIRION_HOME = join(process.cwd(), ".omega", "tirion");
    const config = join(env.TIRION_HOME, "config");
    mkdirSync(config, { recursive: true });
    try {
      writeFileSync(
        join(config, "user-settings.toml"),
        '[provider_profiles.google.authentication.primary]\nsource = "environment"\nname = "GEMINI_API_KEY"\n',
        { flag: "wx" },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    provider.push(
      "--build-provider-profile",
      "google",
      "--build-base-model",
      env.TIRION_BUILD_BASE_MODEL || "gemini-3.1-flash-lite",
    );
  }

  const prompt = `Fix the tech debt in test file ${file} (listed issues: ${finding.evidence}). Do not read any other file; edit only ${file} with one edit. Do not change behavior or exported signatures.\n\nFile content:\n\`\`\`ts\n${fileContentOriginal}\n\`\`\``;

  try {
    await exec(
      executable,
      [
        ...provider,
        "--access", "workspace", "--allow-tool", "read_slice", "--allow-tool", "apply_patch",
        "--prompt-permission-mode",
        "auto-approve-ask",
        "--no-subagents",
        "--no-memory-auto-save",
        "--max-model-requests",
        "20",
        "--timeout",
        "180",
        "--prompt",
        prompt,
      ],
      { env, timeout: 190000, windowsHide: true }
    );
  } catch (err: any) {
    console.error("Tirion run failed or timed out:", err);
  } finally {
    try {
      unlinkSync("tirion-settings.toml");
    } catch {}
  }

  console.log("Running typecheck and tests...");
  let typecheckPassed = false;
  let testsPassed = false;
  try {
    await runCmd("npm", ["run", "typecheck"]);
    typecheckPassed = true;
    await runCmd("npm", ["test"]);
    testsPassed = true;
  } catch {}

  const passed = evaluateTechDebtFixDecision(typecheckPassed, testsPassed);
  if (passed) {
    console.log("Typecheck and tests passed! Committing fix...");
    const gitCmd = process.platform === "win32" ? "cmd" : "git";
    const addArgs = process.platform === "win32" ? ["/c", "git", "add", file] : ["add", file];
    const commitArgs = process.platform === "win32" ? ["/c", "git", "commit", "-m", `refactor: resolve tech debt in ${file}`] : ["commit", "-m", `refactor: resolve tech debt in ${file}`];
    await exec(gitCmd, addArgs, { windowsHide: true });
    await exec(gitCmd, commitArgs, { windowsHide: true });

    try {
      await emitAuditEvent({
        executionId,
        agentId: "techdebtfix",
        actionType: "techdebtfix_apply",
        actionName: "fixTechDebt",
        status: "success",
        metadata: { file, finding },
      }).catch(() => {});
    } catch {}
    console.log("Tech debt fix committed successfully.");
  } else {
    console.log("Fix rejected (typecheck or tests failed). Restoring file from in-memory backup...");
    writeFileSync(file, fileContentOriginal, "utf8");

    try {
      await emitAuditEvent({
        executionId,
        agentId: "techdebtfix",
        actionType: "techdebtfix_apply",
        actionName: "fixTechDebt",
        status: "failure",
        metadata: { file, finding },
        error: "Fix rejected: typecheck or tests failed",
      }).catch(() => {});
    } catch {}
    throw Error("Fix rejected: typecheck or tests failed");
  }
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("shift/scenarios/techdebtfix.ts")) {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const fileArg = args.find(a => !a.startsWith("-")) || "shift/fixtures/techdebt-demo.ts";
  fixTechDebt(fileArg, !apply).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
