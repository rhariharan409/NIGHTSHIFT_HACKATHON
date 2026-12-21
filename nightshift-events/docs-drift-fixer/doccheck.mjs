// Deterministic docs check for mathkit: every documented example must give
// the value it claims, every export must have a "### name" section in
// docs/API.md, and every documented name must still be exported.
// Examples are text (possibly model-written), so they run fenced.
import fs from "node:fs";
import path from "node:path";
import { FORBIDDEN, runFenced, writeText } from "../lib/core.mjs";

export async function docCheck(repo, tag = "check") {
  if (!/^[a-z0-9_-]{1,80}$/i.test(tag)) throw new Error("Invalid check name");
  repo = fs.realpathSync(repo);
  const problems = [];
  const src = fs.readFileSync(path.join(repo, "src", "index.js"), "utf8");
  const exportsList = [...src.matchAll(/export\s+function\s+(\w+)/g)].map((m) => m[1]);
  const docFiles = ["README.md", ...fs.readdirSync(path.join(repo, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
  const api = fs.readFileSync(path.join(repo, "docs", "API.md"), "utf8");
  const documented = [...api.matchAll(/^###\s+`?(\w+)`?/gm)].map((m) => m[1]);

  for (const e of exportsList) if (!documented.includes(e)) problems.push({ kind: "undocumented_export", name: e, file: "docs/API.md" });
  for (const d of documented) if (!exportsList.includes(d)) problems.push({ kind: "documented_but_not_exported", name: d, file: "docs/API.md" });

  const checks = [];
  for (const file of docFiles) {
    const text = fs.readFileSync(path.join(repo, file), "utf8");
    for (const block of text.matchAll(/```js\n([\s\S]*?)```/g)) {
      const code = block[1];
      const names = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']mathkit["']/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()).filter(Boolean));
      for (const n of names) if (!exportsList.includes(n)) problems.push({ kind: "example_imports_missing_export", name: n, file });
      for (const line of code.split("\n")) {
        const m = line.match(/^(.*?)\s*\/\/\s*=>\s*(.+)$/);
        if (m && !/^\s*import\b/.test(m[1])) checks.push({ file, expr: m[1].trim(), expected: m[2].trim(), names });
      }
    }
  }

  const body = checks.map((c, i) => `check(${i}, () => { const { ${c.names.join(", ")} } = mk; return (${c.expr}); }, () => (${c.expected}));`).join("\n");
  const mod = `import * as mk from "../src/index.js";\nimport assert from "node:assert/strict";\nconst out = [];\n` +
    `function check(i, got, want) { try { assert.deepStrictEqual(got(), want()); out.push({ i, ok: true }); } catch (e) { out.push({ i, ok: false, error: String(e.message).split("\\n")[0] }); } }\n` +
    `${body}\nconsole.log(JSON.stringify(out));\n`;
  if (FORBIDDEN.test(checks.map((c) => c.expr + c.expected).join("\n"))) {
    problems.push({ kind: "example_refused", detail: "a docs example uses a forbidden API, so examples were not run" });
  } else if (checks.length) {
    const file = path.join(repo, ".repro", `doccheck-${tag}.mjs`);
    writeText(file, mod);
    const r = await runFenced(repo, file, 20);
    let results = [];
    try { results = JSON.parse(r.stdout.trim().split("\n").at(-1)); } catch { problems.push({ kind: "examples_did_not_run", detail: r.stderr.slice(0, 300) }); }
    if (r.code !== 0 || r.timedOut || !Array.isArray(results) || results.length !== checks.length ||
        results.some((entry, i) => entry?.i !== i || typeof entry.ok !== "boolean")) {
      problems.push({ kind: "incomplete_example_results", detail: "Expected one result per documented example" });
      results = [];
    }
    for (const res of results) if (!res.ok) {
      const c = checks[res.i];
      problems.push({ kind: "example_wrong", file: c.file, example: `${c.expr} // => ${c.expected}`, error: res.error });
    }
  }
  return { ok: problems.length === 0, exports: exportsList, documented, examples: checks.length, problems };
}

// CLI: node doccheck.mjs <repoDir>
if (import.meta.main) {
  const workspace = fs.realpathSync(process.cwd());
  const target = fs.realpathSync(path.resolve(workspace, process.argv[2] ?? "."));
  const relative = path.relative(workspace, target);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
    throw new Error("Select a documentation repository within the working directory");
  const res = await docCheck(target, "cli");
  console.log(JSON.stringify(res, null, 2));
  process.exitCode = res.ok ? 0 : 1;
}
