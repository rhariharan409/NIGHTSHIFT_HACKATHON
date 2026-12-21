// Deterministic docs check for mathkit: every documented example must give
// the value it claims, every export must have a "### name" section in
// docs/API.md, and every documented name must still be exported.
// Examples are text (possibly model-written), so they run fenced.
import fs from "node:fs";
import path from "node:path";
import { FORBIDDEN, runFenced, writeText } from "../lib/core.mjs";

export async function docCheck(repo, tag = "check") {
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
    for (const res of results) if (!res.ok) {
      const c = checks[res.i];
      problems.push({ kind: "example_wrong", file: c.file, example: `${c.expr} // => ${c.expected}`, error: res.error });
    }
  }
  return { ok: problems.length === 0, exports: exportsList, documented, examples: checks.length, problems };
}

// CLI: node doccheck.mjs <repoDir>
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"))) {
  const res = await docCheck(path.resolve(process.argv[2] ?? "."), "cli");
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
