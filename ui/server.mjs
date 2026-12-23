import { fileURLToPath } from "node:url";
import http from "node:http";
import { spawn, execFile } from "node:child_process";
import { URL } from "node:url";
import fs from "node:fs";
import path from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Local layout: E:\Nightshift_hackathon\{ui, six-events, <desks>}
// Night-shift root: ../nightshift-events in the repository, .. in a local copy.
const NS = ((up) => (fs.existsSync(path.join(up, "nightshift-events", "lib", "core.mjs")) ? path.join(up, "nightshift-events") : up))(path.resolve(__dirname, ".."));
// Six-source shift app: repository root, or six-events\ beside the desks locally.
const SIX = fs.existsSync(path.join(NS, "six-events", "shift", "run.ts")) ? path.join(NS, "six-events") : path.resolve(NS, "..");
import { handleNight } from "./night-api.mjs";
const TSX = path.join(SIX, "node_modules", "tsx", "dist", "cli.mjs");

const scenarios = [
  {
    id: "techdebt",
    title: "Tech Debt Remediation",
    description: "Detect and analyze tech debt in fixtures",
    run: { cmd: "npm", args: ["start", "--", "--source", "techdebt"] },
    fix: { cmd: "npm", args: ["run", "techdebt:fix", "--", "shift/fixtures/techdebt-demo.ts", "--apply"], targetFile: "shift/fixtures/techdebt-demo.ts" }
  },
  {
    id: "deps",
    title: "Dependency Issues",
    description: "Detect and fix dependency issues",
    run: { cmd: "npm", args: ["start", "--", "--source", "deps"] },
    fix: { cmd: "npm", args: ["run", "deps:fix"], targetFile: "package.json" }
  },
  {
    id: "flaky",
    title: "Flaky Tests",
    description: "Detect and fix flaky test suites",
    run: { cmd: "npm", args: ["start", "--", "--source", "flaky"] },
    fix: { cmd: "npm", args: ["run", "flaky:fix", "--", "shift/fixtures/flaky-demo.test.ts"], targetFile: "shift/fixtures/flaky-demo.test.ts" }
  },
  {
    id: "prs",
    title: "Pull Request Babysitting",
    description: "Babysit open PRs and check runs",
    run: { cmd: "npm", args: ["start", "--", "--source", "prs"] }
  },
  {
    id: "alerts",
    title: "Alerts Triage",
    description: "Triage incoming alert streams",
    run: { cmd: "npm", args: ["start", "--", "--source", "alerts"] }
  },
  {
    id: "drift",
    title: "Deployment Drift",
    description: "Detect Kubernetes deployment drift",
    run: { cmd: "npm", args: ["start", "--", "--source", "drift"] }
  },
  {
    id: "issue-triage-desk",
    title: "Issue Triage Desk",
    description: "Run issue triage desk once",
    run: { cmd: "node", args: ["desk.mjs", "--max-items", "1", "--exit-when-idle"], cwd: path.join(NS, "issue-triage-desk") }
  },
  {
    id: "overnight-incident-watcher",
    title: "Overnight Incident Watcher",
    description: "Run overnight incident watcher once",
    run: { cmd: "node", args: ["desk.mjs", "--max-items", "1", "--exit-when-idle"], cwd: path.join(NS, "overnight-incident-watcher") }
  },
  {
    id: "docs-drift-fixer",
    title: "Docs Drift Fixer",
    description: "Run docs drift fixer once",
    run: { cmd: "node", args: ["desk.mjs", "--max-items", "1", "--exit-when-idle"], cwd: path.join(NS, "docs-drift-fixer") }
  },
  {
    id: "sonar-fix-desk",
    title: "SonarQube Fix Desk",
    description: "Check the SonarQube fix desk's setup (reads SonarQube, fixes nothing)",
    run: { cmd: "node", args: ["desk.mjs", "--max-items", "0", "--exit-when-idle", "--kind", "setupcheck"], cwd: path.join(NS, "sonar-fix-desk") }
  }
];

function redact(text) {
  if (!text) return "";
  return String(text)
    .replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED]')
    .replace(/ghp_[0-9A-Za-z]{36}/g, '[REDACTED]')
    .replace(/github_pat_[0-9A-Za-z_]{22,}/g, '[REDACTED]')
    .replace(/sk-[0-9a-zA-Z]{20,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-\._~\+\/]+=*/gi, 'Bearer [REDACTED]');
}

const activeRunsByScenario = new Map(); // scenarioId -> runId
const lastRunByScenario = new Map(); // scenarioId -> runId
const runs = new Map(); // runId -> { runId, scenarioId, clients: Set, proc }

let activeShiftProc = null;
let activeShiftInfo = null; // { startTime, folder, source }

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1:4000'}`);
  const pathname = parsedUrl.pathname;

  // No CORS: only pages served by this server (same origin) may call the API.
  if (req.method === "OPTIONS") {
    res.writeHead(403);
    res.end();
    return;
  }
  // Refuse requests whose Host is not this machine (DNS-rebinding guard).
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || "")) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    res.end("Forbidden");
    return;
  }
  try {
    if (await handleNight(req, res, parsedUrl)) return;
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: String(err.message || err) }));
    return;
  }
  // Scenario runs below change things on disk: POSTs need the same header.
  if (req.method === "POST" && req.headers["x-nightshift"] !== "1") {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "missing X-Nightshift header" }));
    return;
  }

  if (req.method === "GET" && pathname === "/api/scenarios") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(scenarios.map(s => ({
      id: s.id,
      title: s.title,
      description: s.description,
      hasFix: !!s.fix,
      targetFile: s.fix?.targetFile || null
    }))));
    return;
  }

  if (req.method === "POST" && pathname === "/api/shift/start") {
    let body = "";
    for await (const chunk of req) { body += chunk; }
    let data = {};
    try { data = JSON.parse(body); } catch {}

    const source = data.id || data.source || "techdebt";
    const minutes = Number(data.minutes || 5);
    const intervalSeconds = Number(data.intervalSeconds || 30);

    const allowedSources = ["techdebt", "deps", "flaky", "prs", "alerts", "drift", "all"];
    // Use the list's own string, not the request's.
    const known = allowedSources.find((s) => s === source);
    if (!known || !Number.isFinite(minutes) || !Number.isFinite(intervalSeconds)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid shift source" }));
      return;
    }

    if (activeShiftProc) {
      res.writeHead(409, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Shift already running" }));
      return;
    }

    const folder = "runs/live-ui-" + known + "-local";
    fs.mkdirSync(path.join(SIX, folder), { recursive: true });

    const proc = spawn(process.execPath, [TSX, "shift/run.ts", "--live", "--source", known, "--minutes", String(Math.trunc(minutes)), "--interval", String(Math.trunc(intervalSeconds)), "--shift", "ui"], {
      cwd: SIX,
      windowsHide: true
    });

    activeShiftProc = proc;
    activeShiftInfo = { startTime: Date.now(), folder, source: known };

    proc.on("close", () => {
      activeShiftProc = null;
    });

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true, folder }));
    return;
  }

  if (req.method === "POST" && pathname === "/api/shift/stop") {
    if (activeShiftProc) {
      activeShiftProc.kill();
      activeShiftProc = null;
      activeShiftInfo = null;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  if (req.method === "GET" && pathname === "/api/shift/status") {
    let running = !!activeShiftProc;
    let elapsedMs = 0;
    let cyclesDone = 0;

    if (activeShiftInfo) {
      elapsedMs = Date.now() - activeShiftInfo.startTime;
      const eventsLog = path.join(SIX, activeShiftInfo.folder, "events.log");
      if (fs.existsSync(eventsLog)) {
        try {
          const content = fs.readFileSync(eventsLog, "utf8");
          const lines = content.split("\n");
          cyclesDone = lines.filter(l => l.includes("checkpoint saved") || l.includes("complete")).length;
        } catch {}
      }
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ running, elapsedMs, cyclesDone }));
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/report/")) {
    // Only a known scenario id is used; the request text never reaches a path.
    const id = scenarios.map((s) => s.id).find((s) => s === pathname.slice("/api/report/".length));
    if (!id) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Unknown scenario"); return; }
    let reportContent = null;

    const runId = lastRunByScenario.get(id);
    if (runId) {
      const candUi = path.join(SIX, "runs", `demo-ui-${runId}-${id}-local`, "report.md");
      if (fs.existsSync(candUi)) {
        reportContent = fs.readFileSync(candUi, "utf8");
      }
    }

    if (!reportContent) {
      const cand1 = path.join(SIX, "runs", `demo-default-${id}-local`, "report.md");
      if (fs.existsSync(cand1)) {
        reportContent = fs.readFileSync(cand1, "utf8");
      }
    }

    if (!reportContent) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("No report yet for this card. Press Run first.");
      return;
    }

    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(reportContent);
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/audit/")) {
    const id = pathname.slice("/api/audit/".length);
    const events = [];
    try {
      const auditPath = path.join(SIX, ".omega", "audit", "audit-events.jsonl");
      if (fs.existsSync(auditPath)) {
        const content = fs.readFileSync(auditPath, "utf8");
        const lines = content.split("\n");
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (ev.executionId && (ev.executionId.startsWith("exec-test") || ev.executionId.startsWith("test-exec"))) continue;
            if (ev.metadata && ev.metadata.mock === true) continue;

            const agentId = String(ev.agentId || "");
            const actionType = String(ev.actionType || "");
            const matchAgent = agentId.toLowerCase().includes(id.toLowerCase());
            let fixPrefix = "";
            if (id === "techdebt") fixPrefix = "techdebtfix";
            else if (id === "flaky") fixPrefix = "flakyfix";
            else if (id === "deps") fixPrefix = "depfix";
            const matchAction = fixPrefix ? actionType.startsWith(fixPrefix) : false;

            if (matchAgent || matchAction) {
              events.push(ev);
            }
          } catch {
            // skip unparsable lines
          }
        }
      }
    } catch {
      // ignore
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(events));
    return;
  }

  if (req.method === "POST" && pathname.startsWith("/api/run/")) {
    const scenarioId = pathname.slice("/api/run/".length);
    const scenario = scenarios.find(s => s.id === scenarioId);
    if (!scenario) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Scenario not found" }));
      return;
    }

    if (activeRunsByScenario.has(scenarioId)) {
      res.writeHead(409, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "A run of this scenario is already active" }));
      return;
    }

    let body = "";
    for await (const chunk of req) {
      body += chunk;
    }

    let mode = "dry";
    try {
      if (body) {
        const json = JSON.parse(body);
        if (json.mode) mode = json.mode;
      }
    } catch {
      // ignore JSON parse error, default to dry
    }

    if (mode === "apply") {
      const confirmHeader = req.headers["x-confirm"] || req.headers["X-Confirm"];
      if (confirmHeader !== "yes") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Apply mode requires header X-Confirm: yes" }));
        return;
      }
    }

    const targetCmd = (mode === "apply" && scenario.fix) ? scenario.fix : scenario.run;
    const runId = Math.random().toString(36).slice(2) + Date.now().toString(36);
    lastRunByScenario.set(scenarioId, runId);

    const args = [...targetCmd.args];
    if (mode !== "apply") {
      const sourceIndex = targetCmd.args.indexOf("--source");
      if (sourceIndex !== -1 && sourceIndex + 1 < targetCmd.args.length) {
        args.push("--shift", "ui-" + runId);
      }
    }

    const runInfo = {
      runId,
      scenarioId,
      clients: new Set(),
      output: []
    };
    runs.set(runId, runInfo);
    activeRunsByScenario.set(scenarioId, runId);

    const proc = spawn(targetCmd.cmd, args, {
      cwd: targetCmd.cwd ? targetCmd.cwd : SIX,
      shell: true,
      windowsHide: true
    });

    runInfo.proc = proc;

    const handleData = (chunk) => {
      const text = redact(chunk.toString());
      runInfo.output.push(text);
      for (const client of runInfo.clients) {
        client.write(`data: ${JSON.stringify({ text })}\n\n`);
      }
    };

    proc.stdout.on("data", handleData);
    proc.stderr.on("data", handleData);

    proc.on("close", (code) => {
      activeRunsByScenario.delete(scenarioId);
      const endMsg = `\n[Process exited with code ${code}]\n`;
      const redEnd = redact(endMsg);
      for (const client of runInfo.clients) {
        client.write(`data: ${JSON.stringify({ text: redEnd })}\n\n`);
        client.write("data: [DONE]\n\n");
        client.end();
      }
      runInfo.clients.clear();
    });

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ runId, scenarioId, mode }));
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/stream/")) {
    const runId = pathname.slice("/api/stream/".length);
    const runInfo = runs.get(runId);
    if (!runInfo) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Run not found");
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive"
    });

    // Send existing output
    for (const chunk of runInfo.output) {
      res.write(`data: ${JSON.stringify({ text: chunk })}\n\n`);
    }

    runInfo.clients.add(res);

    req.on("close", () => {
      runInfo.clients.delete(res);
    });
    return;
  }

  // Serve ui/index.html at root
  if (req.method === "GET" && pathname === "/") {
    res.writeHead(302, { "Location": "/v2/index.html" });
    res.end();
    return;
  }

  if (req.method === "GET" && pathname === "/index.html") {
    try {
      const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Internal Server Error: index.html not found");
    }
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/v2/")) {
    const filePath = path.join(__dirname, "v2", path.basename(pathname));
    if (fs.existsSync(filePath)) {
      const ext = path.extname(filePath);
      let contentType = "text/plain";
      if (ext === ".html") contentType = "text/html";
      else if (ext === ".css") contentType = "text/css";
      else if (ext === ".js") contentType = "text/javascript";
      res.writeHead(200, { "Content-Type": contentType });
      res.end(fs.readFileSync(filePath));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
    return;
  }

let techDebtScanPromise = null;
let cachedTechDebtData = null;
let cachedTechDebtTime = 0;
const TECHDEBT_CACHE_TTL = 5000;

  if (req.method === "GET" && pathname === "/api/techdebt/scan") {
    const now = Date.now();
    if (cachedTechDebtData && (now - cachedTechDebtTime < TECHDEBT_CACHE_TTL)) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(cachedTechDebtData);
      return;
    }

    if (!techDebtScanPromise) {
      techDebtScanPromise = new Promise((resolve, reject) => {
        execFile(process.execPath, [TSX, "shift/scenarios/techdebt-scan-cli.ts"], { cwd: SIX, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
          techDebtScanPromise = null;
          if (error) {
            reject(stderr || error.message);
            return;
          }
          cachedTechDebtData = stdout;
          cachedTechDebtTime = Date.now();
          resolve(stdout);
        });
      });
    }

    techDebtScanPromise.then(
      (stdout) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(stdout);
      },
      (errMessage) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: errMessage }));
      }
    );
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not Found");
});

const PORT = Number(process.env.NIGHTSHIFT_UI_PORT || 4000);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Night Shift UI server running on http://127.0.0.1:${PORT}`);
});
