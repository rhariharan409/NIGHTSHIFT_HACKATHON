// Deterministic docs check for mathkit: every documented example must give
// the value it claims, every export must have a "### name" section in
// docs/API.md, and every documented name must still be exported.
// Examples are text (possibly model-written), so they run fenced.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FORBIDDEN, runFenced } from "../lib/core.mjs";

export async function docCheck(repo, tag = "check") {
  if (!/^[a-z0-9_-]{1,80}$/i.test(tag)) throw new Error("Invalid check name");
  repo = fs.realpathSync(repo);
  for (const name of ["README.md", "docs", "src", "src/index.js", "docs/API.md", ".repro"]) {
    const entry = path.join(repo, name);
    if (fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Linked docs inputs are unsupported");
  }
  const problems = [];
  const src = fs.readFileSync(path.join(repo, "src", "index.js"), "utf8");
  const exportsList = [...src.matchAll(/export\s+function\s+(\w+)/g)].map((m) => m[1]);
  const docFiles = ["README.md", ...fs.readdirSync(path.join(repo, "docs"), { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".md")).map(({ name: f }) => `docs/${f}`)];
  const api = fs.readFileSync(path.join(repo, "docs", "API.md"), "utf8");
  const documented = [...api.matchAll(/^###\s+`?(\w+)`?/gm)].map((m) => m[1]);

  for (const e of exportsList) if (!documented.includes(e)) problems.push({ kind: "undocumented_export", name: e, file: "docs/API.md" });
  for (const d of documented) if (!exportsList.includes(d)) problems.push({ kind: "documented_but_not_exported", name: d, file: "docs/API.md" });

  const checks = [];
  for (const file of docFiles) {
    const text = fs.readFileSync(path.join(repo, file), "utf8").replace(/\r\n/g, "\n");
    for (const block of text.matchAll(/```js\n([\s\S]*?)```/g)) {
      const code = block[1];
      const names = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']mathkit["']/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()).filter(Boolean));
      for (const n of names) if (!exportsList.includes(n)) problems.push({ kind: "example_imports_missing_export", name: n, file });
      for (const line of code.split("\n")) {
        const m = line.match(/^([^\/]*?)\s*\/\/\s*=>\s*(.+)$/);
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
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, mod, { flag: "wx" });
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

// Standalone mode checks the current working directory or a known desk sandbox.
if (import.meta.main) {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const runs = path.join(root, "runs");
  const candidates = [process.cwd(), path.join(root, "template", "mathkit")];
  if (fs.existsSync(runs)) {
    for (const entry of fs.readdirSync(runs, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\d{8}-\d{6}(?:-[a-z0-9_-]+)?$/i.test(entry.name))
        candidates.push(path.join(runs, entry.name, "mathkit"));
    }
  }
  const requested = path.resolve(process.argv[2] ?? ".");
  const target = candidates.find(dir => path.relative(dir, requested) === "" && fs.existsSync(dir) && path.relative(dir, fs.realpathSync(dir)) === "");
  if (!target) throw new Error("Run from the mathkit repository or select a desk sandbox");
  const res = await docCheck(target, "cli");
  console.log(JSON.stringify(res, null, 2));
  process.exitCode = res.ok ? 0 : 1;
}
