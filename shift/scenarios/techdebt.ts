import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Finding } from "../detect.js";
import demo from "../demo.json" with { type: "json" };

async function scanDir(dir: string): Promise<string[]> {
  const results: string[] = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...(await scanDir(fullPath)));
      } else if (entry.isFile() && entry.name.endsWith(".ts")) {
        results.push(fullPath);
      }
    }
  } catch {
    // ignore
  }
  return results;
}

export function parseTechDebtContent(content: string, relPath: string): Finding {
  const lines = content.split(/\r?\n/).length;
  const anyMatches = content.match(/:\s*any\b/g);
  const anyCount = anyMatches ? anyMatches.length : 0;
  const todoMatches = content.match(/\b(TODO|FIXME)\b/gi);
  const todoCount = todoMatches ? todoMatches.length : 0;

  const evidence = `${lines} lines, ${anyCount} ': any', ${todoCount} TODO/FIXME`;
  const action = (lines > 300 || todoCount > 0)
    ? "Needs human review"
    : "Safe to auto-fix";

  return {
    key: JSON.stringify([relPath, lines, anyCount, todoCount]),
    title: "Tech debt: " + relPath,
    evidence,
    action,
  };
}

export async function techDebt(live: boolean): Promise<Finding[]> {
  if (!live) {
    return demo.techdebt;
  }
  const shiftFiles = await scanDir("shift");
  const scriptFiles = await scanDir("scripts");
  const files = [...shiftFiles, ...scriptFiles].sort((a, b) => a.localeCompare(b, "en"));

  const findings: Finding[] = [];
  for (const file of files) {
    let content = "";
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const relPath = relative(process.cwd(), file).replaceAll("\\", "/");
    findings.push(parseTechDebtContent(content, relPath));
  }
  return [...findings, ...(await sonarIssues())];
}

interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  message: string;
}

// Open SonarCloud issues on main (public project: no token needed). Each one
// becomes a finding, so Omega triages it and Tirion drafts the fix review.
// Small code smells are marked safe; bugs, vulnerabilities and anything
// MAJOR or above go to a human.
export async function sonarIssues(): Promise<Finding[]> {
  const project = process.env.SONAR_PROJECT;
  if (!project) return [];
  const query = new URLSearchParams({ componentKeys: project, branch: "main", resolved: "false", ps: "50" });
  try {
    const response = await fetch("https://sonarcloud.io/api/issues/search?" + query, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return [];
    const body = (await response.json()) as { issues?: SonarIssue[] };
    return (body.issues ?? []).map((i) => {
      const file = i.component.slice(i.component.indexOf(":") + 1);
      const safe = i.type === "CODE_SMELL" && ["MINOR", "INFO"].includes(i.severity);
      return {
        key: JSON.stringify(["sonar", i.key]),
        title: "SonarCloud " + i.rule + ": " + file + (i.line ? ":" + i.line : ""),
        evidence: i.severity + " " + i.type + " - " + i.message,
        action: safe ? "Safe to auto-fix" : "Needs human review",
      };
    });
  } catch {
    return [];
  }
}
