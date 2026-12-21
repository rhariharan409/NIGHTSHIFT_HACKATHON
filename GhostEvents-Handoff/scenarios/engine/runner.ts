// Behavioural execution in disposable copies. Authorship: Claude (not Tirion).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import ts from "typescript";
import { dirname, join, relative, resolve, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPORTER = resolve(dirname(fileURLToPath(import.meta.url)), "json-reporter.mjs");

export type Mutation = {
  id: string;
  file: string; // relative to the app dir
  category: string;
  behaviour: string;
  search: string;
  replace: string;
};

export type SuiteRun = {
  executed: number;
  passed: string[];
  failed: string[];
  skipped: string[];
  fileWrappers: number;
  crashed: boolean;
  stderr: string;
  mutationApplied?: boolean;
  mutationValid?: boolean;
  invalidReason?: string;
};

/** Copy app + one test file into a fresh temp dir (same relative layout), optionally mutate the app, run node --test. */
/** Extra project files (relative to the fixture root) the code under test reads from outside the app dir. */
export const runnerOptions: { support: string[] } = { support: [] };

export function runSuite(fixtureRoot: string, appRel: string, suiteFile: string, mutation?: Mutation, placeAt?: string): SuiteRun {
  // The disposable copy lives inside the project (under .ghost/, git-ignored) so that package imports in the
  // copied code still resolve through the project's node_modules.
  mkdirSync(join(fixtureRoot, ".ghost", "work"), { recursive: true });
  const work = mkdtempSync(join(fixtureRoot, ".ghost", "work", "p-"));
  try {
    cpSync(join(fixtureRoot, appRel), join(work, appRel), { recursive: true });
    for (const f of runnerOptions.support) cpSync(join(fixtureRoot, f), join(work, f), { recursive: true });
    // placeAt lets an older version of a test run from the path it originally lived at (its relative imports)
    const suiteRel = relative(fixtureRoot, resolve(placeAt ?? suiteFile));
    mkdirSync(dirname(join(work, suiteRel)), { recursive: true });
    cpSync(resolve(suiteFile), join(work, suiteRel));
    const out: SuiteRun = { executed: 0, passed: [], failed: [], skipped: [], fileWrappers: 0, crashed: false, stderr: "" };
    if (mutation) {
      const target = join(work, appRel, mutation.file);
      const src = readFileSync(target, "utf8");
      out.mutationApplied = src.includes(mutation.search);
      if (!out.mutationApplied) {
        out.mutationValid = false;
        out.invalidReason = "search text not found";
        return out;
      }
      writeFileSync(target, src.replace(mutation.search, mutation.replace));
      // `node --check file.js` treats an ESM .js file without package.json "type" leniently; check as a module via stdin
      let err = "";
      if (/\.(c|m)?tsx?$/.test(target)) {
        // TypeScript source: a syntactic transpile check (type errors are left to the test run itself)
        const t = ts.transpileModule(readFileSync(target, "utf8"), { reportDiagnostics: true, fileName: target,
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
        err = (t.diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).slice(0, 2).join(" ");
      } else {
        const check = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: readFileSync(target, "utf8"), encoding: "utf8" });
        if (check.status !== 0) err = (check.stderr || "syntax error").split("\n").slice(0, 3).join(" ");
      }
      out.mutationValid = !err;
      if (!out.mutationValid) {
        out.invalidReason = "mutant does not compile: " + err;
        return out;
      }
    }
    // A parent node:test process exports NODE_TEST_CONTEXT; inheriting it makes the child stream its results to
    // the parent instead of our reporter (0 tests recorded). The audited suite must run in a clean context.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // TypeScript suites (the team's convention) are loaded through tsx, exactly as `npm test` runs them.
    const loader = /\.(c|m)?tsx?$/.test(suiteRel) ? ["--import", import.meta.resolve("tsx/esm")] : [];
    const r = spawnSync(process.execPath, [...loader, "--test", "--test-reporter=" + pathToFileURL(REPORTER).href, join(work, suiteRel)], {
      cwd: work,
      encoding: "utf8",
      timeout: 120000,
      env,
    });
    out.stderr = (r.stderr || "").slice(-800);
    const fileName = basename(suiteRel);
    for (const line of (r.stdout || "").split("\n")) {
      if (!line.startsWith("{")) continue;
      const e = JSON.parse(line);
      if (e.kind !== "test") continue;
      // node:test reports a file that registered no tests as a single passing "test" named after the file
      if (e.name === fileName || e.name.replace(/\\/g, "/").endsWith("/" + fileName) || e.name === join(work, suiteRel)) {
        out.fileWrappers++;
        continue;
      }
      if (e.skip || e.todo) out.skipped.push(e.name);
      else if (e.event === "pass") out.passed.push(e.name);
      else out.failed.push(e.name);
    }
    out.executed = out.passed.length + out.failed.length;
    out.crashed = r.status !== 0 && out.failed.length === 0;
    return out;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
