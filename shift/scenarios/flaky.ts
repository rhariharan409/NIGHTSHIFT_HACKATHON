import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Finding } from "../detect.js";
import demo from "../demo.json" with { type: "json" };

const exec = promisify(execFile);

export function parseTap(tapOutput: string): Map<string, boolean> {
  const results = new Map<string, boolean>();
  const lines = tapOutput.split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^(ok|not ok)\b(?:\s+\d+)?(?:\s*-\s*|\s+)(.+)$/);
    if (match) {
      const status = match[1] === "ok";
      const name = match[2].trim();
      results.set(name, status);
    }
  }
  return results;
}

export function analyzeRuns(runsResults: Map<string, boolean>[]): Finding[] {
  const testStats = new Map<string, { fails: number; total: number }>();
  const totalRuns = runsResults.length;

  for (const runMap of runsResults) {
    for (const [testName, passed] of runMap.entries()) {
      let stats = testStats.get(testName);
      if (!stats) {
        stats = { fails: 0, total: 0 };
        testStats.set(testName, stats);
      }
      stats.total++;
      if (!passed) {
        stats.fails++;
      }
    }
  }

  const findings: Finding[] = [];
  for (const [testName, stats] of testStats.entries()) {
    if (stats.fails > 0) {
      const isFlaky = stats.fails < totalRuns;
      const title = (isFlaky ? "Flaky test: " : "Broken test: ") + testName;
      const evidence = `failed ${stats.fails} of ${totalRuns} runs`;
      const action = isFlaky
        ? "Investigate test stability and asynchronous timing."
        : "Fix failing test assertion or code defect.";
      findings.push({
        key: JSON.stringify([testName, stats.fails, totalRuns]),
        title,
        evidence,
        action,
      });
    }
  }
  return findings;
}

export async function flaky(live: boolean, runs = 3): Promise<Finding[]> {
  if (!live) {
    return demo.flaky;
  }

  const runsResults: Map<string, boolean>[] = [];
  const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
  const args = ["tsx", "--test", "--test-reporter=tap", "shift/*.test.ts"];

  for (let i = 0; i < runs; i++) {
    try {
      const { stdout } = await exec(cmd, args, { windowsHide: true, timeout: 60000 });
      runsResults.push(parseTap(stdout));
    } catch (err: any) {
      if (err.stdout) {
        runsResults.push(parseTap(err.stdout));
      } else {
        runsResults.push(new Map());
      }
    }
  }

  return analyzeRuns(runsResults);
}
