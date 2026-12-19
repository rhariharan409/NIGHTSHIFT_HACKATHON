import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import crypto from "node:crypto";
import { parseTap, analyzeRuns } from "./flaky.js";
import { emitAuditEvent } from "../../src/audit/audit-logger.js";

const exec = promisify(execFile);

async function runTestFile(file: string): Promise<Map<string, boolean>> {
  const args = ["tsx", "--test", "--test-reporter=tap", file];
  try {
    const { stdout } = await exec("npx", args, { shell: true, encoding: "utf8", windowsHide: true, timeout: 60000 });
    return parseTap(stdout);
  } catch (err: any) {
    const stdoutStr = err.stdout ? (typeof err.stdout === "string" ? err.stdout : String(err.stdout)) : "";
    if (stdoutStr) {
      return parseTap(stdoutStr);
    }
    return new Map();
  }
}

export function evaluateFixDecision(results: boolean[]): boolean {
  return results.length === 10 && results.every(Boolean);
}

export async function fixFlaky(file: string, dryRun = true): Promise<void> {
  const executionId = crypto.randomUUID();
  try {
    await emitAuditEvent({
      executionId,
      agentId: "flakyfix",
      actionType: "flakyfix_start",
      actionName: "fixFlaky",
      status: "pending",
      metadata: { file, dryRun },
    }).catch(() => {});
  } catch {}

  console.log(`Running ${file} 5 times sequentially to detect flakiness...`);
  const initialRuns: Map<string, boolean>[] = [];
  for (let i = 0; i < 5; i++) {
    initialRuns.push(await runTestFile(file));
  }
  const findings = analyzeRuns(initialRuns);
  if (!findings.length) {
    console.log("No flaky or broken tests found in", file);
    return;
  }

  const flakyNames = findings.map(f => f.title);
  console.log("Detected flaky tests:", flakyNames);

  if (dryRun) {
    console.log("Dry run mode. Flaky tests identified:", flakyNames);
    try {
      await emitAuditEvent({
        executionId,
        agentId: "flakyfix",
        actionType: "flakyfix_dry_run",
        actionName: "fixFlaky",
        status: "success",
        metadata: { flakyNames },
      }).catch(() => {});
    } catch {}
    return;
  }

  console.log(`Calling Tirion to fix flakiness in ${file}...`);
  const settingsContent = `[permissions]\nallow = [\n  "Edit(${file})",\n  "Read(*)",\n  "Search(*)"\n]\n`;
  writeFileSync("tirion-settings.toml", settingsContent, "utf8");

  const fileContentOriginal = readFileSync(file, "utf8");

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

  const prompt = `Find the root cause of the randomness in test file ${file} and fix it with a deterministic test. Do not read any other file; edit only ${file} with one edit.\n\nFile content:\n\`\`\`ts\n${fileContentOriginal}\n\`\`\``;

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

  console.log(`Re-running ${file} 10 times to verify fix...`);
  const verificationResults: boolean[] = [];
  for (let i = 0; i < 10; i++) {
    const runMap = await runTestFile(file);
    let allPassed = true;
    for (const passed of runMap.values()) {
      if (!passed) {
        allPassed = false;
        break;
      }
    }
    verificationResults.push(allPassed);
  }

  const passedAll = evaluateFixDecision(verificationResults);
  if (passedAll) {
    console.log("All 10 verification runs passed! Committing fix...");
    const gitCmd = process.platform === "win32" ? "cmd" : "git";
    const addArgs = process.platform === "win32" ? ["/c", "git", "add", file] : ["add", file];
    const commitArgs = process.platform === "win32" ? ["/c", "git", "commit", "-m", "fix(test): remove flakiness"] : ["commit", "-m", "fix(test): remove flakiness"];
    await exec(gitCmd, addArgs, { windowsHide: true });
    await exec(gitCmd, commitArgs, { windowsHide: true });

    try {
      await emitAuditEvent({
        executionId,
        agentId: "flakyfix",
        actionType: "flakyfix_apply",
        actionName: "fixFlaky",
        status: "success",
        metadata: { file, verificationResults },
      }).catch(() => {});
    } catch {}
    console.log("Flakiness fix committed successfully.");
  } else {
    console.log("Fix rejected (some verification runs failed). Restoring file...");
    let isTracked = false;
    try {
      const gitCmd = process.platform === "win32" ? "cmd" : "git";
      const lsArgs = process.platform === "win32" ? ["/c", "git", "ls-files", "--error-match", file] : ["ls-files", "--error-match", file];
      await exec(gitCmd, lsArgs, { windowsHide: true });
      isTracked = true;
    } catch {
      isTracked = false;
    }

    if (isTracked) {
      const gitCmd = process.platform === "win32" ? "cmd" : "git";
      const checkoutArgs = process.platform === "win32" ? ["/c", "git", "checkout", "--", file] : ["checkout", "--", file];
      await exec(gitCmd, checkoutArgs, { windowsHide: true });
    } else {
      writeFileSync(file, fileContentOriginal, "utf8");
    }

    try {
      await emitAuditEvent({
        executionId,
        agentId: "flakyfix",
        actionType: "flakyfix_apply",
        actionName: "fixFlaky",
        status: "failure",
        metadata: { file, verificationResults },
        error: "Fix rejected: verification runs failed",
      }).catch(() => {});
    } catch {}
    throw Error("Fix rejected: verification runs failed");
  }
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("shift/scenarios/flakyfix.ts")) {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const fileArg = args.find(a => !a.startsWith("-")) || "shift/fixtures/flaky-demo.test.ts";
  fixFlaky(fileArg, !apply).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
