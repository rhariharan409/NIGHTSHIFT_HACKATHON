// Shared engine for the night-shift desks: process runner, hash-chained audit
// log, Omega and Tirion callers with quota-aware model fallback, SonarCloud
// scan, fenced repro runner, and the timed feed loop.
import { eventsRoot, omega, tirion } from "./paths.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

export const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
export function deskConfig(file) {
  const config = readJson(file);
  config.omega.launcher = omega;
  config.tirion.exe = tirion;
  return config;
}

// Windows briefly locks a file another process is copying (EBUSY/EPERM): retry
// for up to ~3 s instead of crashing.
export function retrySync(fn) {
  for (let i = 0; ; i++) {
    try { return fn(); }
    catch (e) { if (i >= 60 || !/EBUSY|EPERM|EACCES/.test(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
  }
}

// Atomic write: a kill or power cut mid-write leaves the old file, never half a file.
export const writeText = (p, s) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeSync(fd, s); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (i >= 20 || !/EPERM|EBUSY|EACCES/.test(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
  }
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const nowIso = () => new Date().toISOString();
export const clip = (s, n = 2000) => (s && s.length > n ? s.slice(0, n) + `…[+${s.length - n} chars]` : s);

export function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

export function run(cmd, args, { cwd, timeoutMs = 120000, env, input } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = "", stderr = "", timedOut = false, settled = false, child;
    try { child = spawn(cmd, args, { cwd, env: env ?? process.env, windowsHide: true, shell: false }); }
    catch (e) { resolve({ code: -1, stdout: "", stderr: String(e), ms: 0, timedOut: false }); return; }
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
    const timer = setTimeout(() => { timedOut = true; spawn(path.join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); }, timeoutMs);
    const finish = (code) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ code, stdout, stderr, ms: Date.now() - started, timedOut }); };
    child.on("error", (e) => { stderr += String(e); finish(-1); });
    child.on("close", (code) => finish(code ?? -1));
  });
}

export function extractJson(text) {
  const cleaned = String(text).replace(/```(?:json)?/g, "");
  const start = cleaned.indexOf("{"), end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}

// ---------- run folder + audit ----------
// With resume=true, reopen the newest run of this kind that never finished
// (no result.json) instead of starting a new one. Returns resumed: true then.
export function createRun(root, kind, { resume = false } = {}) {
  if (kind && !/^[a-z0-9_-]{1,64}$/i.test(kind)) throw new Error("Invalid run name");
  const runs = path.join(root, "runs");
  let runId = null, resumed = false;
  if (resume && fs.existsSync(runs)) {
    const hit = fs.readdirSync(runs).filter((d) => (kind ? d.endsWith(`-${kind}`) : true) && fs.existsSync(path.join(runs, d, "audit.jsonl")))
      .sort().reverse().find((d) => !fs.existsSync(path.join(runs, d, "result.json")));
    if (hit) { runId = hit; resumed = true; }
  }
  runId ??= new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-") + (kind ? `-${kind}` : "");
  const RUN = path.join(runs, runId);
  const dirs = { runId, RUN, resumed, ARTIFACTS: path.join(RUN, "artifacts"), OMEGA_WORK: path.join(RUN, "omega-work") };
  fs.mkdirSync(dirs.ARTIFACTS, { recursive: true });
  fs.mkdirSync(dirs.OMEGA_WORK, { recursive: true });
  writeText(path.join(runs, "LATEST"), runId);
  return dirs;
}

// Resumed desks reload what they saved: state.json is merged into the fresh state.
export function loadState(RUN, state, extra = {}) {
  const p = path.join(RUN, "state.json");
  if (fs.existsSync(p)) Object.assign(state, readJson(p));
  for (const [name, target] of Object.entries(extra)) {
    const f = path.join(RUN, name);
    if (fs.existsSync(f)) { const v = readJson(f); Array.isArray(target) ? target.push(...v) : Object.assign(target, v); }
  }
  return state;
}

export function createAudit(file, runId) {
  let seq = 0, head = "GENESIS", repaired = null;
  // Resume an existing log (morning approvals, or a restart after a crash or
  // power cut) without breaking the chain. Only a torn LAST line (cut
  // mid-write) is dropped, and that is recorded; nothing earlier is touched.
  if (fs.existsSync(file)) {
    const raw = retrySync(() => fs.readFileSync(file, "utf8"));
    const lines = raw.split("\n").filter((l) => l.trim());
    const parse = (l) => { try { const r = JSON.parse(l); return r.hash && r.seq ? r : null; } catch { return null; } };
    let last = lines.length ? parse(lines.at(-1)) : null;
    if (lines.length && !last) {
      repaired = { dropped_bytes: Buffer.byteLength(lines.pop()) };
      last = lines.length ? parse(lines.at(-1)) : null;
      if (lines.length && !last) throw new Error(`${file}: more than the last line is damaged; refusing to continue the chain`);
    }
    if (repaired) {
      retrySync(() => fs.writeFileSync(file, lines.length ? lines.join("\n") + "\n" : ""));
      repaired.kept_records = lines.length;
    }
    if (last) { seq = last.seq; head = last.hash; }
  }
  const fd = retrySync(() => fs.openSync(file, "a"));
  const audit = (actor, event, data = {}, ref = null) => {
    const rec = { seq: ++seq, ts: nowIso(), run_id: runId, actor, event, ref, data, prev: head };
    head = sha256(JSON.stringify(rec));
    fs.writeSync(fd, JSON.stringify({ ...rec, hash: head }) + "\n");
    fs.fsyncSync(fd); // on disk before we move on: survives a power cut
    console.log(`${rec.ts} ${actor.padEnd(18)} ${event}${ref ? ` [${ref}]` : ""}`);
  };
  audit.info = () => ({ seq, head });
  if (repaired) audit("desk", "audit.repaired", { ...repaired, note: "last line was cut off by an interruption; dropped so the chain stays intact" });
  return audit;
}

// After an interruption the sandbox may be mid-branch with half-made edits:
// put it back on main at the last commit we know was finished.
export async function recoverSandbox(git, { mainHead, branches = [], cleanPaths = ["."] } = {}) {
  await git(["merge", "--abort"]);
  await git(["checkout", "-q", "-f", "main"]);
  if (mainHead) await git(["reset", "-q", "--hard", mainHead]);
  await git(["clean", "-q", "-fd", "--", ...cleanPaths]);
  const deleted = [];
  for (const b of branches) if ((await git(["branch", "-q", "-D", b])).code === 0) deleted.push(b);
  return { head: (await git(["rev-parse", "HEAD"])).stdout.trim(), deleted_branches: deleted };
}

// ---------- models: quota-aware fallback ----------
const TRANSIENT = /\b(500|502|503|504)\b|UNAVAILABLE|stalled|ETIMEDOUT|ECONNRESET|high demand|at capacity/i;
const QUOTA = /RESOURCE_EXHAUSTED|exceeded your current quota|\b429\b/i;
const DAILY = /per day|requests per day|PerDay/i;

// benchFile (optional): where benches are kept, so a restarted desk does not
// spend requests re-discovering that a model's daily quota is gone.
export function createModelPool(audit, benchFile = null) {
  const until = benchFile && fs.existsSync(benchFile) ? readJson(benchFile) : {}; // model -> ms timestamp it is benched until
  const saveBench = () => { if (benchFile) writeText(benchFile, JSON.stringify(until, null, 2)); };
  // add-gemini-key.ps1 touches this file after storing a new key: models
  // benched before that moment get another chance on the new key.
  const marker = process.env.NIGHTSHIFT_KEY_MARKER || path.join(eventsRoot, ".gemini-key-rotated");
  let keyStamp = fs.existsSync(marker) ? fs.statSync(marker).mtimeMs : 0;
  const checkKey = () => {
    const now = fs.existsSync(marker) ? fs.statSync(marker).mtimeMs : 0;
    if (now > keyStamp) {
      keyStamp = now;
      const freed = Object.keys(until).filter((m) => until[m] > Date.now());
      for (const m of freed) delete until[m];
      saveBench();
      audit("desk", "model.key_rotated", { freed_models: freed, note: "a new Gemini key was stored; benched models are tried again" });
    }
  };
  return {
    usable: (models) => { checkKey(); return models.filter((m) => !(until[m] > Date.now())); },
    // Returns "retry" | "next" and benches a model whose quota ran out.
    judge(model, text, who, ref) {
      if (QUOTA.test(text)) {
        const daily = DAILY.test(text);
        const mins = daily ? 24 * 60 : 2;
        until[model] = Date.now() + mins * 60000;
        saveBench();
        audit("desk", "model.benched", { model, by: who, reason: daily ? "daily free-tier quota used up" : "per-minute rate limit", benched_min: mins }, ref);
        return "next";
      }
      return TRANSIENT.test(text) ? "retry" : "next";
    },
  };
}

// ---------- Omega ----------
export async function omegaCall({ config, audit, pool, specPath, input, role, ref, cwd }) {
  audit(`omega:${role}`, "omega.request", { spec: path.basename(specPath), input_chars: input.length, input_sha256: sha256(input) }, ref);
  // Answers are cached per (spec, role, input): an item redone after an
  // interruption gets the same answer back without spending quota again.
  const cacheFile = cwd ? path.join(cwd, "cache", `${sha256(`${path.basename(specPath)}\n${role}\n${input}`)}.json`) : null;
  if (cacheFile && fs.existsSync(cacheFile)) {
    try {
      const hit = readJson(cacheFile);
      audit(`omega:${role}`, "omega.result", { model: hit.model, cached: true, note: "answer reused after a restart", output: hit.output }, ref);
      return hit.output;
    } catch {}
  }
  const models = pool.usable(config.omega.models);
  if (!models.length) { audit(`omega:${role}`, "omega.no_model", { reason: "every configured model is benched for quota" }, ref); return null; }
  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await run(process.execPath, [config.omega.launcher, "run", "--spec", specPath, "--input", input.slice(0, 24000),
        "--backend", config.omega.backend, "--model", model, "--no-mcp"], { cwd, timeoutMs: config.omega.timeoutSeconds * 1000 });
      const parsed = r.code === 0 ? extractJson(r.stdout) : null;
      if (parsed) {
        audit(`omega:${role}`, "omega.result", { model, attempt, ms: r.ms, output: parsed }, ref);
        if (cacheFile) writeText(cacheFile, JSON.stringify({ model, at: nowIso(), output: parsed }));
        return parsed;
      }
      const reason = r.timedOut ? "timeout" : r.code === 0 ? "unparseable_output" : "error";
      audit(`omega:${role}`, "omega.attempt_failed", { model, attempt, ms: r.ms, exit_code: r.code, reason, stdout: clip(r.stdout, 500), stderr: clip(r.stderr, 500) }, ref);
      if (reason === "unparseable_output") continue;
      if (pool.judge(model, r.stderr + r.stdout, "omega", ref) === "next") break;
      await sleep(15000 * attempt);
    }
  }
  audit(`omega:${role}`, "omega.gave_up", { tried: models }, ref);
  return null;
}

// ---------- Tirion ----------
// reset(): undo a failed model's edits before the next model tries.
export async function tirionCall({ config, audit, pool, cwd, prompt, ref, artifactsDir, reset, access = "workspace", timeoutSeconds, deadline }) {
  const resultFile = path.join(artifactsDir, "tirion-result.json");
  const models = pool.usable(config.tirion.models);
  if (!models.length) { audit("tirion", "tirion.no_model", { reason: "every configured model is benched for quota" }, ref); return null; }
  for (const model of models) {
    const budget = deadline ? fixBudgetSeconds(config, deadline) : (timeoutSeconds ?? config.tirion.timeoutSeconds);
    if (!budget) { audit("tirion", "tirion.out_of_time", { reason: "run window ends before another attempt fits" }, ref); return null; }
    audit("tirion", "tirion.request", { model, timeout_s: budget, access }, ref);
    fs.rmSync(resultFile, { force: true });
    const r = await run(config.tirion.exe, ["-C", cwd, "--prompt", prompt,
      "--build-provider-profile", config.tirion.provider, "--build-base-model", model,
      "--format", "result-json", "--result-file", resultFile, "--timeout", String(budget),
      "--access", access, "--prompt-permission-mode", "allow-and-record", "--no-subagents"],
      { cwd, timeoutMs: (budget + 60) * 1000 });
    writeText(path.join(artifactsDir, `tirion-${model}.stderr.txt`), r.stderr);
    const parsed = extractJson(r.stdout) || (fs.existsSync(resultFile) ? extractJson(fs.readFileSync(resultFile, "utf8")) : null);
    const usd = parsed?.usage?.session?.estimated_usd_micros ?? 0;
    if (r.code === 0 && !r.timedOut && parsed?.outcome?.status === "completed") {
      audit("tirion", "tirion.result", { model, session_id: parsed.session_id, tools: parsed.tools, permissions: parsed.permissions,
        model_steps: parsed.model_steps, cost_usd: usd / 1e6, summary: clip(parsed.final_text, 1200) }, ref);
      return { model, usd, ...parsed };
    }
    audit("tirion", "tirion.attempt_failed", { model, exit_code: r.code, timed_out: r.timedOut, ms: r.ms, session_id: parsed?.session_id ?? null,
      status: parsed?.outcome?.status ?? null, cost_usd: usd / 1e6, stderr: clip(r.stderr.split("\n").filter((l) => /error|quota|refus|failed/i.test(l)).join("\n"), 800) }, ref);
    if (reset) await reset();
    const verdict = pool.judge(model, r.stderr, "tirion", ref);
    if (verdict === "retry" || r.code === 75) await sleep(20000);
  }
  return null;
}

// ---------- SonarCloud ----------
// Merge gate: once SonarCloud is configured, nothing merges unless the quality
// gate of that change is OK. Without SonarCloud the merge is allowed but the
// audit log says plainly that the gate was not checked.
export function sonarMergeGate(sonar, scan) {
  const configured = !!(sonar.token && sonar.organization && sonar.projectKey);
  if (!configured) return { allowed: true, gate: "not_configured" };
  const status = scan?.status ?? "not_scanned";
  return { allowed: status === "OK", gate: status };
}

export function sonarSettings(config) {
  return {
    hostUrl: process.env.SONAR_HOST_URL || config.sonar.hostUrl,
    organization: process.env.SONAR_ORGANIZATION || config.sonar.organization,
    projectKey: process.env.SONAR_PROJECT_KEY || config.sonar.projectKey,
    token: process.env.SONAR_TOKEN || "",
    timeoutSeconds: config.sonar.timeoutSeconds ?? 600,
  };
}

export async function sonarScan({ sonar, audit, cwd, ref, artifactsDir, version, sources = "src", tests = "test" }) {
  const missing = [["SONAR_TOKEN", sonar.token], ["SONAR_ORGANIZATION", sonar.organization], ["SONAR_PROJECT_KEY", sonar.projectKey]].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) { audit("sonar", "sonar.skipped", { reason: "not configured", missing }, ref); return { status: "skipped" }; }
  const npxCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
  audit("sonar", "sonar.scan_started", { host: sonar.hostUrl, project: sonar.projectKey, version }, ref);
  const r = await run(process.execPath, [npxCli, "-y", "@sonar/scan", `-Dsonar.host.url=${sonar.hostUrl}`, `-Dsonar.organization=${sonar.organization}`,
    `-Dsonar.projectKey=${sonar.projectKey}`, `-Dsonar.sources=${sources}`, `-Dsonar.tests=${tests}`, `-Dsonar.projectVersion=${version}`, "-Dsonar.scm.disabled=true"],
    { cwd, timeoutMs: sonar.timeoutSeconds * 1000, env: { ...process.env, SONAR_TOKEN: sonar.token } });
  writeText(path.join(artifactsDir, "sonar-scan.log"), r.stdout + "\n" + r.stderr);
  if (r.code !== 0) { audit("sonar", "sonar.scan_failed", { exit_code: r.code, timed_out: r.timedOut, tail: clip((r.stdout + r.stderr).split("\n").slice(-15).join("\n"), 1200) }, ref); return { status: "scan_failed" }; }
  try {
    const task = fs.readFileSync(path.join(cwd, ".scannerwork", "report-task.txt"), "utf8");
    const get = (k) => (task.match(new RegExp(`^${k}=(.*)$`, "m")) || [])[1];
    const headers = { Authorization: `Bearer ${sonar.token}` };
    let analysisId = null;
    for (let i = 0; i < 60 && !analysisId; i++) {
      const t = await (await fetch(get("ceTaskUrl"), { headers })).json();
      if (t.task?.status === "SUCCESS") analysisId = t.task.analysisId;
      else if (["FAILED", "CANCELED"].includes(t.task?.status)) throw new Error(`compute engine ${t.task.status}`);
      else await sleep(5000);
    }
    if (!analysisId) throw new Error("analysis did not finish in 5 minutes");
    const gate = await (await fetch(`${sonar.hostUrl}/api/qualitygates/project_status?analysisId=${analysisId}`, { headers })).json();
    const out = { status: gate.projectStatus?.status ?? "UNKNOWN", analysisId, dashboard: get("dashboardUrl"),
      failing: (gate.projectStatus?.conditions ?? []).filter((c) => c.status === "ERROR").map((c) => c.metricKey) };
    audit("sonar", "sonar.quality_gate", out, ref);
    return out;
  } catch (e) {
    audit("sonar", "sonar.gate_unavailable", { error: String(e.message || e) }, ref);
    return { status: "gate_unavailable" };
  }
}

// ---------- sandbox git repo + fenced repro ----------
export const gitIn = (dir) => (args) => run("git", ["-C", dir, ...args], { timeoutMs: 60000 });

// On resume, reuse the sandbox if it got as far as its baseline commit;
// otherwise (cut off while it was being built) build it again.
export async function ensureSandbox(templateDir, sandbox, resumed) {
  if (resumed && fs.existsSync(path.join(sandbox, ".git"))) {
    const base = await gitIn(sandbox)(["rev-list", "--max-parents=0", "HEAD"]);
    if (base.code === 0 && base.stdout.trim()) return { baseline: base.stdout.trim().split("\n")[0], reused: true };
  }
  if (fs.existsSync(sandbox)) fs.rmSync(sandbox, { recursive: true, force: true });
  return { baseline: await makeSandbox(templateDir, sandbox), reused: false };
}

export async function makeSandbox(templateDir, sandbox) {
  const git = gitIn(sandbox);
  fs.cpSync(templateDir, sandbox, { recursive: true });
  writeText(path.join(sandbox, ".gitignore"), ".repro/\n.scannerwork/\nnode_modules/\n");
  await git(["init", "-q", "-b", "main"]);
  await git(["config", "user.name", "nightshift-desk"]);
  await git(["config", "user.email", "nightshift-desk@localhost"]);
  await git(["config", "core.autocrlf", "false"]);
  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", "baseline"]);
  fs.mkdirSync(path.join(sandbox, ".repro"), { recursive: true });
  return (await git(["rev-parse", "HEAD"])).stdout.trim();
}

export const FORBIDDEN = /child_process|worker_threads|node:fs|["']fs["']|fs\/promises|node:net|node:http|node:https|["']https?["']|node:dgram|node:vm|process\.binding|require\s*\(|import\s*\(|\beval\s*\(|new\s+Function|fetch\s*\(|process\.env|process\.kill/;

// Model-written code runs read-only inside the sandbox, with no child processes.
export function runFenced(sandbox, file, timeoutSeconds = 20) {
  return run(process.execPath, ["--permission", `--allow-fs-read=${sandbox}`, file], { cwd: path.dirname(file), env: { SystemRoot: process.env.SystemRoot }, timeoutMs: timeoutSeconds * 1000 });
}

export function classifyRepro(r) {
  if (r.timedOut) return "inconclusive";
  if (r.code === 0) return "not_reproduced";
  if (/SyntaxError|ERR_MODULE_NOT_FOUND|ERR_ACCESS_DENIED|does not provide an export/.test(r.stderr)) return "inconclusive";
  return "reproduced";
}

export async function changedFiles(git) {
  const s = await git(["status", "--porcelain"]);
  return s.stdout.split("\n").map((l) => l.slice(3).trim().replace(/^"|"$/g, "")).filter(Boolean);
}

// ---------- timed feed loop ----------
// feed items carry releaseAtMinute; handle(item) processes one. Heartbeats keep
// the audit log alive for the whole planned window.
//
// Checkpointing (pull-the-plug safe): pass `checkpoint` (an object kept inside
// the desk's state, e.g. state.loop) and `save` (writes the desk's state). The
// loop records the run's start, deadline and feed clock, the items finished, and
// the item in progress. On a restart with the same checkpoint the clock and
// deadline carry on from the original start, finished items are skipped, and an
// item that was cut off is handed to onInterrupted(id) for clean-up and then
// done again from its beginning.
export async function feedLoop({ root, feed, audit, durationMin, scale, maxItems, exitWhenIdle, heartbeatMin, pollSec, handle, heartbeat, onStop, label,
  checkpoint = null, save = null, onInterrupted = null }) {
  const cp = checkpoint ?? {};
  const resumed = !!cp.startedMs;
  if (!resumed) Object.assign(cp, { startedMs: Date.now(), deadlineMs: Date.now() + durationMin * 60000, scale, durationMin, done: [], current: null, resumes: [] });
  const started = cp.startedMs, deadline = cp.deadlineMs;
  scale = cp.scale;
  const released = new Set(cp.done);
  const persist = () => save?.();
  if (resumed) {
    const interrupted = cp.current;
    const info = { resumed_at: nowIso(), elapsed_min: Math.round((Date.now() - started) / 60000),
      remaining_min: Math.round((deadline - Date.now()) / 60000), done: cp.done, interrupted: interrupted ?? null,
      pending_in_feed: feed.filter((i) => !released.has(i[label])).length };
    cp.resumes.push({ at: info.resumed_at, interrupted: interrupted ?? null, done: cp.done.length });
    cp.current = null;
    if (interrupted != null) {
      // onInterrupted cleans up and may answer { alreadyDone: true } when the
      // item had finished and was saved just before the cut: keep it, don't redo.
      info.recovery = (await onInterrupted?.(interrupted)) ?? null;
      if (info.recovery?.alreadyDone) { cp.done.push(interrupted); released.add(interrupted); }
    }
    audit("desk", "desk.resumed", info, interrupted != null ? String(interrupted) : null);
    persist();
  } else persist();
  let lastBeat = Date.now(), stopping = false;
  const stop = async (reason) => {
    if (stopping) return; stopping = true;
    audit("desk", "desk.stopped", { reason, done: cp.done.length, in_progress: cp.current });
    await onStop?.(reason);
    process.exit(0);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  const stopFile = path.join(root, "runs", "STOP");
  if (fs.existsSync(stopFile)) fs.rmSync(stopFile);

  while (Date.now() < deadline && !stopping) {
    const elapsed = (Date.now() - started) / 60000;
    const due = feed.filter((i) => !released.has(i[label]) && i.releaseAtMinute / scale <= elapsed);
    for (const item of due) {
      if (released.size >= maxItems || Date.now() >= deadline) break;
      const id = item[label];
      released.add(id);
      cp.current = id; persist();
      audit("desk", "item.started", { item: id }, String(id));
      try { await handle(item, { deadline }); }
      catch (e) { audit("desk", "item.error", { error: String(e.stack || e) }, String(id)); }
      cp.done.push(id); cp.current = null; persist();
      audit("desk", "item.checkpoint", { item: id, done: cp.done.length, pending_in_feed: feed.length - released.size }, String(id));
      if (fs.existsSync(stopFile)) break;
    }
    if (fs.existsSync(stopFile)) { fs.rmSync(stopFile); await stop("stop requested by stop-desk.ps1"); }
    if (Date.now() - lastBeat >= heartbeatMin * 60000) {
      lastBeat = Date.now();
      const next = feed.filter((i) => !released.has(i[label])).sort((a, b) => a.releaseAtMinute - b.releaseAtMinute)[0];
      audit("desk", "desk.heartbeat", { elapsed_min: Math.round(elapsed), remaining_min: Math.round((deadline - Date.now()) / 60000),
        released: released.size, pending_in_feed: feed.length - released.size, next_at_min: next ? Math.round(next.releaseAtMinute / scale) : null, ...(heartbeat?.() ?? {}) });
    }
    if (exitWhenIdle && released.size >= Math.min(maxItems, feed.length)) { audit("desk", "desk.idle_exit", { reason: "--exit-when-idle and every item handled" }); break; }
    await sleep(Math.min(pollSec * 1000, Math.max(1000, deadline - Date.now())));
  }
  return { deadline };
}

export function commonArgs(config) {
  return {
    durationMin: Number(argValue("--minutes", config.durationMinutes)),
    scale: Number(argValue("--scale", config.feedClockScale ?? 1)),
    maxItems: Number(argValue("--max-items", Infinity)),
    exitWhenIdle: process.argv.includes("--exit-when-idle"),
    fitFeed: process.argv.includes("--fit-feed"),
    heartbeatMin: Number(argValue("--heartbeat", config.heartbeatMinutes)),
    pollSec: Number(argValue("--poll", config.pollSeconds)),
    kind: argValue("--kind", process.argv.includes("--exit-when-idle") ? "validate" : "night"),
    resume: process.argv.includes("--resume"),
  };
}

// --fit-feed: speed the feed clock up so every item is released within the
// first 70% of the run (a 5-minute run still sees the whole night's feed).
export function fitFeed(args, feed) {
  if (!args.fitFeed) return;
  const last = Math.max(...feed.map((i) => i.releaseAtMinute), 1);
  args.scale = Math.max(1, last / (args.durationMin * 0.7));
}

// Tirion's per-fix timeout, shrunk to the time left in the run (min 60 s).
// Returns 0 when there is no time for a fix.
export function fixBudgetSeconds(config, deadline) {
  const left = Math.floor((deadline - Date.now()) / 1000) - 20;
  if (left < 60) return 0;
  return Math.min(config.tirion.timeoutSeconds, left);
}
