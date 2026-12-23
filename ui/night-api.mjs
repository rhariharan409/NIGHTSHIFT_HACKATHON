// Night Session API for the UI: the 6-hour session with all 9 events (three
// desks + the six sources of six-events), the live timeline, the control
// buttons (start / pull plug / resume / stop), the Gemini key pool, and audit
// log downloads (raw files or the full verified submission zip).
//
// Every POST needs the header X-Nightshift: 1. Browsers cannot send a custom
// header cross-site without a CORS preflight, which this server never grants,
// so another website cannot press these buttons for you.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Night-shift root: ../nightshift-events in the repository, .. in a local copy.
const NS = ((up) => (fs.existsSync(path.join(up, "nightshift-events", "lib", "core.mjs")) ? path.join(up, "nightshift-events") : up))(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const LOGS = path.join(NS, "audit-logs");
const SIX = fs.existsSync(path.join(NS, "six-events", "shift", "run.ts")) ? path.join(NS, "six-events") : path.resolve(NS, "..");
const DESKS = ["issue-triage-desk", "overnight-incident-watcher", "docs-drift-fixer", "sonar-fix-desk", "six-events"];
const SOURCES = ["alerts", "drift", "prs", "techdebt", "deps", "flaky"];
const EVENTS = [
  { id: "issue-triage-desk", title: "Issue Triage Desk", desk: "issue-triage-desk", kind: "desk" },
  { id: "overnight-incident-watcher", title: "Overnight Incident Watcher", desk: "overnight-incident-watcher", kind: "desk" },
  { id: "docs-drift-fixer", title: "Docs Drift Fixer", desk: "docs-drift-fixer", kind: "desk" },
  { id: "sonar-fix-desk", title: "SonarQube Fix Desk", desk: "sonar-fix-desk", kind: "desk" },
  { id: "alerts", title: "Alerts Triage", desk: "six-events", kind: "source" },
  { id: "drift", title: "Deployment Drift", desk: "six-events", kind: "source" },
  { id: "prs", title: "Pull Request Babysitting", desk: "six-events", kind: "source" },
  { id: "techdebt", title: "Tech Debt Remediation", desk: "six-events", kind: "source" },
  { id: "deps", title: "Dependency Issues", desk: "six-events", kind: "source" },
  { id: "flaky", title: "Flaky Tests", desk: "six-events", kind: "source" },
];
const KEYFILE = path.join(os.homedir(), ".nightshift", "gemini-keys.txt");
const STAMP_RE = /^\d{8}-\d{6}$/;

const json = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } };
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
const current = () => { try { return fs.readFileSync(path.join(LOGS, "CURRENT"), "utf8").trim(); } catch { return null; } };
// Only a session folder that really exists is used: the name comes from the
// directory listing, never from the request.
const sessionDir = (stamp) => {
  let hit;
  try { hit = fs.readdirSync(LOGS).find((d) => d === stamp && STAMP_RE.test(d)); } catch { hit = undefined; }
  return hit ? path.join(LOGS, hit) : null;
};
const POWERSHELL = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const readLines = (p) => { try { return fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const fp = (k) => crypto.createHash("sha256").update(k).digest("hex").slice(0, 8);

function runDir(desk, tag) {
  const runs = path.join(desk === "six-events" ? SIX : path.join(NS, desk), "runs");
  if (!tag || !fs.existsSync(runs)) return null;
  const hit = fs.readdirSync(runs).filter((d) => d.endsWith(`-${tag}`) || d.includes(`-${tag}-`)).sort().at(-1);
  return hit ? path.join(runs, hit) : null;
}

function verify(recs) {
  let prev = "GENESIS";
  for (const [i, r] of recs.entries()) {
    const { hash, ...rec } = r;
    if (rec.prev !== prev || rec.seq !== i + 1 || hash !== crypto.createHash("sha256").update(JSON.stringify(rec)).digest("hex")) return { intact: false, brokenAt: i + 1 };
    prev = hash;
  }
  return { intact: true };
}

function eventStatus(stamp) {
  const dir = sessionDir(stamp);
  const meta = dir ? readJson(path.join(dir, "session.json")) : null;
  const tag = meta?.tag ?? (stamp ? "s" + stamp.replace("-", "") : null);
  const pids = (dir && readJson(path.join(dir, "pids.json"))) || {};
  const deskInfo = {};
  for (const desk of DESKS) {
    const rd = runDir(desk, tag);
    const recs = rd ? readLines(path.join(rd, "audit.jsonl")) : [];
    const last = recs.at(-1);
    deskInfo[desk] = { run: rd ? path.basename(rd) : null, records: recs.length, recs, last_event: last?.event ?? null, last_ts: last?.ts ?? null,
      running: !!pids[desk] && alive(pids[desk]), finished: !!rd && fs.existsSync(path.join(rd, "result.json")),
      resumed: recs.filter((r) => r.event === "desk.resumed").length, chain: verify(recs) };
  }
  const events = EVENTS.map((e) => {
    const d = deskInfo[e.desk];
    if (e.kind === "desk") {
      const done = d.recs.filter((r) => r.event === "item.checkpoint").length;
      const inProgress = (() => { const s = [...d.recs].reverse().find((r) => r.event === "item.started" || r.event === "item.checkpoint"); return s?.event === "item.started" ? s.ref : null; })();
      const fixes = d.recs.filter((r) => r.event === "tirion.result").length;
      const omega = d.recs.filter((r) => r.event === "omega.result").length;
      return { ...e, records: d.records, running: d.running, finished: d.finished, resumed: d.resumed, chain: d.chain.intact, last_event: d.last_event, last_ts: d.last_ts,
        done, in_progress: inProgress, omega_calls: omega, tirion_results: fixes };
    }
    const mine = d.recs.filter((r) => r.ref === e.id);
    const last = mine.at(-1);
    return { ...e, records: mine.length, running: d.running, finished: d.finished, resumed: d.resumed, chain: d.chain.intact, last_event: last?.event ?? null, last_ts: last?.ts ?? null,
      done: mine.filter((r) => r.event === "item.checkpoint").length, in_progress: last?.event === "item.started" || last?.event === "source.collected" ? e.id : null,
      omega_calls: mine.filter((r) => r.event === "omega.result").length, tirion_results: mine.filter((r) => r.event === "tirion.result").length,
      reused: mine.filter((r) => r.event === "review.reused").length };
  });
  const health = dir ? readJson(path.join(dir, "health.json")) : null;
  const sup = dir ? readLines(path.join(dir, "supervisor", "audit.jsonl")) : [];
  return {
    stamp, tag, meta, events, health,
    desks: Object.fromEntries(Object.entries(deskInfo).map(([k, v]) => [k, { run: v.run, records: v.records, running: v.running, finished: v.finished, resumed: v.resumed, chain_intact: v.chain.intact, last_event: v.last_event, last_ts: v.last_ts }])),
    supervisor: { running: !!(dir && fs.existsSync(path.join(dir, "supervisor.pid")) && alive(fs.readFileSync(path.join(dir, "supervisor.pid"), "utf8").trim())), records: sup.length,
      recent: sup.filter((r) => !/heartbeat/.test(r.event)).slice(-8).map((r) => ({ ts: r.ts, event: r.event, data: r.data })) },
    summary: dir && fs.existsSync(path.join(dir, "SUMMARY.md")) ? fs.readFileSync(path.join(dir, "SUMMARY.md"), "utf8") : null,
    pull_plug: dir && fs.existsSync(path.join(dir, "pull-plug.log")) ? fs.readFileSync(path.join(dir, "pull-plug.log"), "utf8").trim().split(/\r?\n/) : [],
    zip: !!dir && fs.existsSync(path.join(LOGS, `nightshift-audit-${path.basename(dir)}.zip`)),
  };
}

function sessions() {
  if (!fs.existsSync(LOGS)) return [];
  return fs.readdirSync(LOGS).filter((d) => STAMP_RE.test(d) && fs.statSync(path.join(LOGS, d)).isDirectory()).sort().reverse().map((stamp) => {
    const dir = path.join(LOGS, stamp);
    const meta = readJson(path.join(dir, "session.json"));
    let records = 0;
    for (const desk of DESKS) { const f = path.join(dir, desk, "audit.jsonl"); if (fs.existsSync(f)) records += readLines(f).length; }
    const tl = path.join(dir, "timeline.log");
    return { stamp, minutes: meta?.minutes ?? null, started: meta?.startedAt ?? null, records, finished: fs.existsSync(path.join(dir, "SUMMARY.md")),
      pulled: fs.existsSync(path.join(dir, "pull-plug.log")), zip: fs.existsSync(path.join(LOGS, `nightshift-audit-${stamp}.zip`)),
      timeline_bytes: fs.existsSync(tl) ? fs.statSync(tl).size : 0, current: stamp === current() };
  });
}

function runScript(script, args) {
  return new Promise((resolve) => {
    const p = spawn(POWERSHELL, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(NS, script), ...args], { cwd: NS, windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 150000);
    p.on("close", (code) => { clearTimeout(t); resolve({ code, output: out.replace(/\x1b\[[0-9;]*m/g, "") }); });
  });
}

async function body(req) { let b = ""; for await (const c of req) { b += c; if (b.length > 10000) break; } try { return JSON.parse(b || "{}"); } catch { return {}; } }

function send(res, file, name, type) {
  if (!file || !fs.existsSync(file)) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
  res.writeHead(200, { "Content-Type": type, "Content-Disposition": `attachment; filename="${name}"`, "Content-Length": fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
}

export async function handleNight(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith("/api/night/")) return false;
  if (req.method === "POST" && req.headers["x-nightshift"] !== "1") { json(res, 403, { error: "missing X-Nightshift header" }); return true; }

  if (req.method === "GET" && p === "/api/night/status") { json(res, 200, eventStatus(url.searchParams.get("stamp") || current())); return true; }
  if (req.method === "GET" && p === "/api/night/sessions") { json(res, 200, sessions()); return true; }

  if (req.method === "GET" && p === "/api/night/timeline") {
    const dir = sessionDir(url.searchParams.get("stamp") || current());
    const f = dir && path.join(dir, "timeline.log");
    if (!f || !fs.existsSync(f)) { json(res, 200, { text: "", offset: 0 }); return true; }
    const size = fs.statSync(f).size;
    let from = Number(url.searchParams.get("offset") || 0);
    if (!(from >= 0) || from > size) from = 0;
    if (from === 0 && size > 200000) from = size - 200000; // first view: last 200 KB
    const fd = fs.openSync(f, "r"); const buf = Buffer.alloc(size - from); fs.readSync(fd, buf, 0, buf.length, from); fs.closeSync(fd);
    json(res, 200, { text: buf.toString("utf8"), offset: size });
    return true;
  }

  if (req.method === "GET" && p === "/api/night/download") {
    const dir = sessionDir(url.searchParams.get("stamp") || current());
    if (!dir) { json(res, 404, { error: "no such session" }); return true; }
    const stamp = path.basename(dir);
    const kind = url.searchParams.get("file") || "zip";
    if (kind === "zip") {
      // Always rebuild: a session still running gets a fresh, verified snapshot.
      const out = path.join(LOGS, `nightshift-audit-${stamp}.zip`);
      const r = await new Promise((resolve) => { const c = spawn(process.execPath, [path.join(NS, "export-audit.mjs"), stamp], { windowsHide: true }); c.on("close", resolve); });
      if (!fs.existsSync(out)) { json(res, 500, { error: "export failed", exit: r }); return true; }
      send(res, out, `nightshift-audit-${stamp}.zip`, "application/zip");
      return true;
    }
    const files = { timeline: ["timeline.log", "text/plain"], summary: ["SUMMARY.md", "text/markdown"], tools: ["TOOL-USAGE.md", "text/markdown"], morning: ["MORNING-REPORT.md", "text/markdown"], supervisor: [path.join("supervisor", "audit.jsonl"), "application/x-ndjson"] };
    if (files[kind]) { send(res, path.join(dir, files[kind][0]), `${stamp}-${path.basename(files[kind][0]).replace("audit.jsonl", "supervisor-audit.jsonl")}`, files[kind][1]); return true; }
    if (DESKS.includes(kind)) { send(res, path.join(dir, kind, "audit.jsonl"), `${stamp}-${kind}-audit.jsonl`, "application/x-ndjson"); return true; }
    json(res, 400, { error: "unknown file" });
    return true;
  }

  if (req.method === "POST" && p === "/api/night/action") {
    const b = await body(req);
    const minutes = Math.max(1, Math.min(720, Number(b.minutes) || 360));
    const map = { start: ["start-nightshift.ps1", ["-Minutes", String(minutes), "-NoWatch"]], "pull-plug": ["pull-plug.ps1", []],
      resume: ["resume-nightshift.ps1", ["-NoWatch"]], stop: ["stop-nightshift.ps1", []] };
    if (!map[b.action]) { json(res, 400, { error: "unknown action" }); return true; }
    if (b.action === "start") {
      const cur = current(); const dir = sessionDir(cur);
      const pids = dir ? readJson(path.join(dir, "pids.json")) : null;
      if (pids && Object.values(pids).some(alive)) { json(res, 409, { error: `session ${cur} is still running; stop it first` }); return true; }
    }
    json(res, 200, await runScript(...map[b.action]));
    return true;
  }

  if (req.method === "GET" && p === "/api/night/tools") {
    // Omega + Tirion usage report. Rebuilt at most every 2 minutes (it asks
    // Tirion about each session); the HTML exports are made once per session.
    const stamp = url.searchParams.get("stamp") || current();
    const dir = sessionDir(stamp);
    if (!dir || !fs.existsSync(dir)) { json(res, 404, { error: "no such session" }); return true; }
    const f = path.join(dir, "tool-usage.json");
    const fresh = fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 120000;
    if (!fresh || url.searchParams.get("refresh") === "1") {
      await new Promise((resolve) => { const c = spawn(process.execPath, [path.join(NS, "tool-usage.mjs"), path.basename(dir)], { windowsHide: true }); c.on("close", resolve); });
    }
    const data = readJson(f);
    json(res, data ? 200 : 500, data ?? { error: "report not available" });
    return true;
  }
  if (req.method === "GET" && p === "/api/night/tirion-session") {
    const dir = sessionDir(url.searchParams.get("stamp") || current());
    const id = url.searchParams.get("id") || "";
    if (!dir || !/^sess_[0-9a-f]{8,32}$/.test(id)) { json(res, 400, { error: "bad request" }); return true; }
    const f = path.join(dir, "tirion-sessions", `${id}.html`);
    if (!fs.existsSync(f)) { json(res, 404, { error: "no export for this session yet" }); return true; }
    // A Tirion export is self-contained; show it with scripts and network blocked.
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:", "X-Content-Type-Options": "nosniff" });
    fs.createReadStream(f).pipe(res);
    return true;
  }

  if (req.method === "GET" && p === "/api/night/keys") {
    const keys = fs.existsSync(KEYFILE) ? fs.readFileSync(KEYFILE, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
    json(res, 200, { pool_size: keys.length, fingerprints: keys.map(fp) });
    return true;
  }
  if (req.method === "POST" && p === "/api/night/keys") {
    const b = await body(req);
    const key = String(b.key || "").trim();
    if (!/^[A-Za-z0-9_\-]{30,60}$/.test(key)) { json(res, 400, { error: "that does not look like a Gemini API key" }); return true; }
    fs.mkdirSync(path.dirname(KEYFILE), { recursive: true });
    const keys = fs.existsSync(KEYFILE) ? fs.readFileSync(KEYFILE, "utf8").split(/\r?\n/).map((l) => l.trim()) : [];
    if (keys.includes(key)) { json(res, 200, { added: false, note: "already in the pool", pool_size: keys.filter(Boolean).length }); return true; }
    fs.appendFileSync(KEYFILE, key + "\n");
    json(res, 200, { added: true, fingerprint: fp(key), pool_size: keys.filter(Boolean).length + 1 });
    return true;
  }

  json(res, 404, { error: "unknown night endpoint" });
  return true;
}
