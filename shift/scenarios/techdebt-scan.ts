import { readFile, readdir } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import ts from "typescript";

export type IssueRule = "console-log" | "any-type" | "todo" | "ts-ignore" | "long-file";
export type IssueSeverity = "low" | "medium" | "high";

export interface Issue {
  file: string;
  line: number;
  rule: IssueRule;
  severity: IssueSeverity;
  message: string;
  autoFixable: boolean;
}

export interface TechDebtScanResult {
  scannedFiles: number;
  issues: Issue[];
}

async function scanDir(dir: string): Promise<string[]> {
  const results: string[] = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.name === "node_modules" || entry.name.endsWith(".d.ts")) {
        continue;
      }
      if (entry.isDirectory()) {
        results.push(...(await scanDir(fullPath)));
      } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
        results.push(fullPath);
      }
    }
  } catch {
    // ignore unreadable dirs
  }
  return results;
}

export async function scanTechDebt(dirs: string[]): Promise<TechDebtScanResult> {
  const fileSet = new Set<string>();
  for (const dir of dirs) {
    const absDir = resolve(dir);
    const files = await scanDir(absDir);
    for (const file of files) {
      if (!file.includes("node_modules") && !file.endsWith(".d.ts")) {
        fileSet.add(file);
      }
    }
  }

  const sortedFiles = Array.from(fileSet).sort((a, b) => a.localeCompare(b));
  const issues: Issue[] = [];
  let scannedFiles = 0;

  for (const file of sortedFiles) {
    let content = "";
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }
    scannedFiles++;
    const relPath = relative(process.cwd(), file).replaceAll("\\", "/");
    const fileName = basename(file);
    const firstLine = content.split(/\r?\n/)[0] || "";
    const isCliScript =
      relPath.startsWith("scripts/") ||
      relPath.includes("/scripts/") ||
      fileName === "run.ts" ||
      fileName === "publish.ts" ||
      firstLine.startsWith("#!");

    const sourceFile = ts.createSourceFile(
      file,
      content,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );

    // 1. Long file check (> 300 lines)
    const linesCount = content.split(/\r?\n/).length;
    if (linesCount > 300) {
      issues.push({
        file: relPath,
        line: 1,
        rule: "long-file",
        severity: "high",
        message: `File exceeds 300 lines (${linesCount} lines)`,
        autoFixable: false,
      });
    }

    const seenCommentRanges = new Set<string>();

    function visit(node: ts.Node) {
      // Check leading comments for node
      ts.forEachLeadingCommentRange(content, node.pos, (pos, end) => {
        const commentKey = `${pos}-${end}`;
        if (seenCommentRanges.has(commentKey)) return;
        seenCommentRanges.add(commentKey);

        const commentText = content.substring(pos, end);
        const { line } = sourceFile.getLineAndCharacterOfPosition(pos);
        const lineNum = line + 1;

        if (/\b(TODO|FIXME)\b/.test(commentText)) {
          issues.push({
            file: relPath,
            line: lineNum,
            rule: "todo",
            severity: "low",
            message: `TODO/FIXME comment: ${commentText.trim()}`,
            autoFixable: false,
          });
        }

        if (/@ts-ignore\b/.test(commentText)) {
          issues.push({
            file: relPath,
            line: lineNum,
            rule: "ts-ignore",
            severity: "medium",
            message: "@ts-ignore comment",
            autoFixable: false,
          });
        }
      });

      // console.log check
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        if (
          ts.isPropertyAccessExpression(expr) &&
          ts.isIdentifier(expr.expression) &&
          expr.expression.text === "console" &&
          expr.name.text === "log"
        ) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          issues.push({
            file: relPath,
            line: line + 1,
            rule: "console-log",
            severity: "low",
            message: isCliScript
              ? "console.log in a CLI script (likely intentional output)"
              : "console.log call",
            autoFixable: !isCliScript,
          });
        }
      }

      // explicit any check
      if (node.kind === ts.SyntaxKind.AnyKeyword) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        issues.push({
          file: relPath,
          line: line + 1,
          rule: "any-type",
          severity: "medium",
          message: "Explicit 'any' type",
          autoFixable: false,
        });
      }

      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }

  // Sort by file then line
  issues.sort((a, b) => {
    if (a.file !== b.file) {
      return a.file.localeCompare(b.file);
    }
    return a.line - b.line;
  });

  return { scannedFiles, issues };
}

export function formatTechDebtSummary(result: TechDebtScanResult): string {
  const counts: Record<string, number> = {
    "console-log": 0,
    "any-type": 0,
    "todo": 0,
    "ts-ignore": 0,
    "long-file": 0,
  };
  let autoFixableCount = 0;

  for (const issue of result.issues) {
    if (counts[issue.rule] !== undefined) {
      counts[issue.rule]++;
    }
    if (issue.autoFixable) {
      autoFixableCount++;
    }
  }

  const lines = [
    `Scanned Files: ${result.scannedFiles}`,
    `Total Issues: ${result.issues.length} (${autoFixableCount} auto-fixable)`,
    `- console-log: ${counts["console-log"]}`,
    `- any-type: ${counts["any-type"]}`,
    `- todo: ${counts["todo"]}`,
    `- ts-ignore: ${counts["ts-ignore"]}`,
    `- long-file: ${counts["long-file"]}`,
  ];

  return lines.join("\n");
}
