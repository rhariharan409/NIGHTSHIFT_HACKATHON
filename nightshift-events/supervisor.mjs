#!/usr/bin/env node
// Night-shift supervisor: keeps a session alive for its whole window.
//   - restarts any desk (or the collector) that dies on its own, with --resume
//   - switches to the next Gemini key in the pool when a quota runs out
//   - keeps Windows from sleeping while the session runs
//   - writes health.json (read by the UI) and, at the end, the submission zip
// Everything it does lands in its own hash-chained audit log:
//   audit-logs\<stamp>\supervisor\audit.jsonl
// node supervisor.mjs <sessionDir>
// Keys never appear in logs: only "key #n" and an 8-char fingerprint.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deskDir, tirion as TIRION_BIN, sessionFromArgs, nodeExe, powershellExe } from "./lib/paths.mjs";
import * as core from "./lib/core.mjs";

const NS = path.dirname(fileURLToPath(import.meta.url));
const { dir: session } = sessionFromArgs();
const meta = core.readJson(path.join(session, "session.json"));
const { tag } = meta;
const minutes = Number(meta.minutes);
const short = minutes <= 30;
const interval = Number(meta.interval ?? (short ? 120 : 300));
const SUP = path.join(session, "supervisor");
fs.mkdirSync(SUP, { recursive: true });
const audit = core.createAudit(path.join(SUP, "audit.jsonl"), `supervisor-${tag}`);
const pidsFile = path.join(session, "pids.json");
const healthFile = path.join(session, "health.json");
const stopFlag = path.join(session, "STOPPING");
const TIRION = TIRION_BIN;
const OMEGA = path.join(process.env.APPDATA, "npm", "node_modules", "@future-agi", "omega", "omega-launch.cjs");
const KEYDIR = path.join(os.homedir(), ".nightshift");
const KEYS = path.join(KEYDIR, "gemini-keys.txt");
const KEYSTATE = path.join(KEYDIR, "gemini-keys.state.json");
const MARKER = path.join(NS, ".gemini-key-rotated");
const POLL_MS = 15000;

const DESKS = {
  "issue-triage-desk": { script: "desk.mjs" },
  "overnight-incident-watcher": { script: "desk.mjs" },
  "docs-drift-fixer": { script: "desk.mjs" },
  "sonar-fix-desk": { script: "desk.mjs" },
  "six-events": { script: "run.ts" },
};
const deskArgs = (d) => d === "six-events"
  ? ["node_modules\\tsx\\dist\\cli.mjs", "shift\\run.ts", "--tirion", "--shift", tag, "--minutes", String(minutes), "--interval", String(interval)]
  : ["desk.mjs", "--resume", "--minutes", String(minutes), "--kind", tag, ...(short ? ["--fit-feed", "--heartbeat", "1", "--poll", "10"] : [])];
const deskEnv = () => ({ ...process.env, TIRION_BIN: TIRION, TIRION_BUILD_PROVIDER_PROFILE: "google",
  TIRION_BUILD_BASE_MODEL: process.env.TIRION_BUILD_BASE_MODEL || "gemini-3.5-flash-lite" });

function runDir(desk) {
  const runs = path.join(deskDir(desk), "runs");
  if (!fs.existsSync(runs)) return null;
  const hit = fs.readdirSync(runs).filter((d) => d.endsWith(`-${tag}`) || d.includes(`-${tag}-`)).sort().at(-1);
  return hit ? path.join(runs, hit) : null;
}
const finished = (desk) => { const r = runDir(desk); return !!r && fs.existsSync(path.join(r, "result.json")); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readPids = () => (fs.existsSync(pidsFile) ? core.readJson(pidsFile) : {});

// ---------- keep the machine awake ----------
// SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) held by a child
// PowerShell for as long as the supervisor lives (it exits with its parent).
let awake = null;
function keepAwake() {
  const ps = `Add-Type -Namespace W -Name P -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);';
[W.P]::SetThreadExecutionState(0x80000001) | Out-Null
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep 30 }`;
  awake = spawn(powershellExe, ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true, stdio: "ignore" });
  audit("supervisor", "machine.keep_awake", { pid: awake.pid, note: "Windows will not sleep while the session runs (screen may still turn off)" });
}

// ---------- Gemini key pool ----------
const fp = (k) => core.sha256(k).slice(0, 8);
const loadKeys = () => (fs.existsSync(KEYS) ? fs.readFileSync(KEYS, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : []);
const loadKeyState = () => (fs.existsSync(KEYSTATE) ? core.readJson(KEYSTATE) : { current: null, exhausted: {} });
const saveKeyState = (s) => core.writeText(KEYSTATE, JSON.stringify(s, null, 2));
let lastRotation = 0;

function runCmd(cmd, args, { input, timeoutMs = 90000 } = {}) {
  return core.run(cmd, args, { input, timeoutMs });
}
async function applyKey(key) {
  const t = await runCmd(TIRION, ["auth", "set", "google"], { input: key + "\n" });
  const o = await runCmd(process.execPath, [OMEGA, "login", "google", "--api-key", "--key", key]);
  return t.code === 0 && o.code === 0;
}
async function probeKey() {
  // One tiny request through Omega on the lightest model: is the key alive now?
  const work = path.join(SUP, "probe");
  fs.mkdirSync(work, { recursive: true });
  const spec = path.join(work, "probe.agent.json");
  fs.writeFileSync(spec, JSON.stringify({ id: "probe", name: "Probe", instructions: "Answer with only what is requested.", model: "google:gemini-3.5-flash-lite" }));
  const r = await core.run(process.execPath, [OMEGA, "run", "--spec", spec, "--input", "Reply with only: OK", "--backend", "google", "--model", "gemini-3.5-flash-lite", "--no-mcp"], { cwd: work, timeoutMs: 90000 });
  return { ok: r.code === 0 && /OK/.test(r.stdout), quota: /RESOURCE_EXHAUSTED|quota|\b429\b/i.test(r.stderr + r.stdout) };
}
async function rotateKey(reason) {
  const keys = loadKeys();
  const st = loadKeyState();
  if (st.current) st.exhausted[st.current] = new Date().toISOString();
  const dayAgo = Date.now() - 24 * 3600e3;
  const candidates = keys.filter((k) => fp(k) !== st.current && !(st.exhausted[fp(k)] && Date.parse(st.exhausted[fp(k)]) > dayAgo));
  if (!candidates.length) {
    saveKeyState(st);
    audit("supervisor", "key.pool_empty", { reason, pool_size: keys.length, note: "no unused key left: add one with .\\add-gemini-key.ps1 -Pool or in the UI; desks keep running on the models that still answer" });
    return false;
  }
  for (const key of candidates) {
    const n = keys.indexOf(key) + 1;
    if (!(await applyKey(key))) { audit("supervisor", "key.apply_failed", { key: `#${n}`, fingerprint: fp(key) }); continue; }
    const p = await probeKey();
    if (!p.ok) {
      st.exhausted[fp(key)] = new Date().toISOString();
      audit("supervisor", "key.rejected", { key: `#${n}`, fingerprint: fp(key), quota: p.quota, note: "probe failed; trying the next key" });
      continue;
    }
    st.current = fp(key);
    saveKeyState(st);
    fs.writeFileSync(MARKER, new Date().toISOString()); // desks retry benched models on the new key
    audit("supervisor", "key.rotated", { reason, key: `#${n}`, fingerprint: fp(key), pool_size: keys.length, probe: "ok" });
    return true;
  }
  saveKeyState(st);
  audit("supervisor", "key.pool_empty", { reason, pool_size: keys.length, note: "every remaining key failed its probe" });
  return false;
}

// ---------- watch the desks' audit logs for quota trouble ----------
const seen = {};
function scanForQuota() {
  const hits = [];
  for (const desk of Object.keys(DESKS)) {
    const dir = runDir(desk);
    if (!dir) continue;
    const f = path.join(dir, "audit.jsonl");
    if (!fs.existsSync(f)) continue;
    let lines;
    try { lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean); } catch { continue; }
    if (seen[desk] === undefined) seen[desk] = lines.length; // only react to new events
    for (const l of lines.slice(seen[desk])) {
      try {
        const r = JSON.parse(l);
        if ((r.event === "model.benched" && /daily/.test(r.data?.reason ?? "")) || /\.no_model$/.test(r.event)) hits.push(`${desk}: ${r.event} ${r.data?.model ?? ""}`.trim());
      } catch {}
    }
    seen[desk] = lines.length;
  }
  return hits;
}

// ---------- restart what died ----------
const restarts = {};
function startDesk(desk) {
  const n = (restarts[desk] = (restarts[desk] ?? 0) + 1);
  const p = spawn(nodeExe, deskArgs(desk), { cwd: deskDir(desk), env: deskEnv(), windowsHide: true, detached: true,
    stdio: ["ignore", fs.openSync(path.join(session, `${desk}.auto-${n}.console.log`), "a"), fs.openSync(path.join(session, `${desk}.auto-${n}.console.err.log`), "a")] });
  p.unref();
  return p.pid;
}
function startCollector() {
  const p = spawn(nodeExe, [path.join(NS, "collect-audit.mjs"), session, tag, pidsFile], { cwd: NS, windowsHide: true, detached: true, stdio: "ignore" });
  p.unref();
  fs.writeFileSync(path.join(session, "collector.pid"), String(p.pid));
  return p.pid;
}
const restartLog = {}; // desk -> [ms]
const startedAt = {}; // desk -> ms it was last (re)started by us, or supervisor start

// ---------- health ----------
function deskHealth(desk, pid) {
  const dir = runDir(desk);
  const h = { pid, alive: !!pid && alive(pid), finished: finished(desk), restarts: restarts[desk] ?? 0, records: 0, last_event: null, last_ts: null, silent_min: null };
  if (dir && fs.existsSync(path.join(dir, "audit.jsonl"))) {
    try {
      const lines = fs.readFileSync(path.join(dir, "audit.jsonl"), "utf8").split("\n").filter(Boolean);
      h.records = lines.length;
      const last = JSON.parse(lines.at(-1));
      h.last_event = last.event; h.last_ts = last.ts; h.silent_min = Math.round((Date.now() - Date.parse(last.ts)) / 60000);
    } catch {}
  }
  return h;
}

// ---------- submission package ----------
async function packageSession() {
  const mr = await core.run(process.execPath, [path.join(NS, "morning-report.mjs"), path.basename(session)], { timeoutMs: 120000 });
  audit("supervisor", "morning_report.written", { ok: mr.code === 0 });
  const tu = await core.run(process.execPath, [path.join(NS, "tool-usage.mjs"), path.basename(session)], { timeoutMs: 600000 });
  audit("supervisor", tu.code === 0 ? "tools.report_written" : "tools.report_failed", { file: "TOOL-USAGE.md", exit_code: tu.code });
  const zip = path.join(NS, "audit-logs", `nightshift-audit-${path.basename(session)}.zip`);
  const r = await core.run(process.execPath, [path.join(NS, "export-audit.mjs"), session, zip], { timeoutMs: 300000 });
  audit("supervisor", r.code === 0 ? "session.packaged" : "session.package_failed", { zip, exit_code: r.code, out: core.clip(r.stdout + r.stderr, 600) });
  // Leave the morning report in Discord too, if a webhook is set up (the URL is never logged).
  const dc = await core.run(process.execPath, [path.join(NS, "post-discord.mjs"), path.basename(session)], { timeoutMs: 120000 });
  const sent = dc.code === 0 && /posted/.test(dc.stdout);
  audit("supervisor", sent ? "morning_report.posted_to_discord" : dc.code === 0 ? "morning_report.discord_not_configured" : "morning_report.discord_failed", { exit_code: dc.code, out: core.clip(dc.stdout.replace(/https:\/\/\S*webhooks\S*/g, "[webhook]") + dc.stderr, 300) });
}

// ---------- main loop ----------
audit("supervisor", "supervisor.start", { pid: process.pid, session: path.basename(session), tag, minutes, deadline_note: "desks keep their own deadline", key_pool_size: loadKeys().length });
keepAwake();
const silenceWarned = {};
const supStart = Date.now();
while (true) {
  if (fs.existsSync(stopFlag)) { audit("supervisor", "supervisor.stopped", { reason: "stop requested (STOPPING flag)" }); break; }
  const pids = readPids();
  let changed = false;
  for (const desk of Object.keys(DESKS)) {
    const pid = pids[desk];
    if (finished(desk)) continue;
    if (pid && alive(pid)) continue;
    // Died without finishing: restart it, unless it is crash-looping.
    const recent = (restartLog[desk] ??= []).filter((t) => Date.now() - t < 3600e3);
    restartLog[desk] = recent;
    if (recent.length >= 6) {
      if (recent.length === 6) { audit("supervisor", "desk.crash_loop", { desk, restarts_last_hour: recent.length, note: "not restarting again this hour; see its console logs" }); recent.push(Date.now()); }
      continue;
    }
    if (fs.existsSync(stopFlag)) break;
    const newPid = startDesk(desk);
    recent.push(Date.now());
    pids[desk] = newPid; changed = true; startedAt[desk] = Date.now();
    audit("supervisor", "desk.auto_restarted", { desk, old_pid: pid ?? null, new_pid: newPid, mode: "resume", restarts: restarts[desk] }, desk);
  }
  if (changed) core.writeText(pidsFile, JSON.stringify(pids, null, 2));

  const colPid = fs.existsSync(path.join(session, "collector.pid")) ? Number(fs.readFileSync(path.join(session, "collector.pid"), "utf8").trim()) : null;
  const allDone = Object.keys(DESKS).every(finished);
  if (!allDone && !(colPid && alive(colPid))) {
    const np = startCollector();
    audit("supervisor", "collector.auto_restarted", { old_pid: colPid, new_pid: np });
  }

  const quota = scanForQuota();
  if (quota.length && Date.now() - lastRotation > 10 * 60000) {
    lastRotation = Date.now();
    audit("supervisor", "quota.exhausted_seen", { events: quota.slice(0, 10) });
    await rotateKey(quota[0]);
  }

  const desks = Object.fromEntries(Object.keys(DESKS).map((d) => [d, deskHealth(d, pids[d])]));
  for (const [d, h] of Object.entries(desks)) {
    const limit = short ? 5 : 20;
    const upMin = (Date.now() - (startedAt[d] ?? supStart)) / 60000;
    if (h.alive && h.silent_min !== null && h.silent_min >= limit && upMin >= limit && !silenceWarned[d]) {
      silenceWarned[d] = true;
      audit("supervisor", "desk.quiet", { desk: d, silent_min: h.silent_min, note: "no audit record for a while; probably inside a long model call" }, d);
    }
    if (h.silent_min !== null && h.silent_min < limit) silenceWarned[d] = false;
  }
  const ks = loadKeyState();
  const keys = loadKeys();
  core.writeText(healthFile, JSON.stringify({
    updated: new Date().toISOString(), session: path.basename(session), tag, minutes, supervisor_pid: process.pid,
    started: meta.startedAt, all_finished: allDone, desks,
    collector: { pid: colPid, alive: !!colPid && alive(colPid) },
    keys: { pool_size: keys.length, current: ks.current ? `#${keys.findIndex((k) => fp(k) === ks.current) + 1} (${ks.current})` : "the key stored before the run",
      exhausted_today: Object.values(ks.exhausted ?? {}).filter((t) => Date.now() - Date.parse(t) < 24 * 3600e3).length },
  }, null, 2));

  if (allDone) {
    // Give the collector time to write SUMMARY.md, then package everything.
    for (let i = 0; i < 24 && !fs.existsSync(path.join(session, "SUMMARY.md")); i++) await core.sleep(5000);
    await core.sleep(6000);
    audit("supervisor", "session.finished", { note: "every desk wrote result.json" });
    await packageSession();
    break;
  }
  await core.sleep(POLL_MS);
}
try { awake?.kill(); } catch {}
process.exit(0);
