#!/usr/bin/env node
// Traffic simulator: sends one burst of requests through the service's real
// code and appends JSON log lines, so errors carry genuine stack traces.
// node logsim.mjs <sandboxDir> <burst.json> <logFile>
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [sandbox, burstFile, logFile] = process.argv.slice(2);
const burst = JSON.parse(fs.readFileSync(burstFile, "utf8"));
const { handle } = await import(pathToFileURL(path.join(sandbox, "src", "server.js")).href);

let seq = 0;
const reqId = () => `${burst.id}-${String(++seq).padStart(3, "0")}`;
const addr = { street: "12 Anna Salai", city: "Chennai", zip: "600002" };
const makers = {
  normal: (i) => [
    { route: "/ship", order: { id: `o${i}`, customer: { name: "Ravi", address: addr } } },
    { route: "/price", items: [{ price: 250, qty: 2 }, { price: 999, qty: 1 }] },
    { route: "/pay", orderId: `o${i}`, amount: 1499 },
  ][i % 3],
  no_address: (i) => ({ route: "/ship", order: { id: `m${i}`, customer: { name: "Meena" } } }),
  empty_cart: () => ({ route: "/price", items: [] }),
  gateway_down: (i) => ({ route: "/pay", orderId: `p${i}`, amount: 2500, gatewayDown: true }),
};

const reqs = [];
for (let i = 0; i < (burst.normal ?? 0); i++) reqs.push(makers.normal(i));
for (const f of burst.faults ?? []) for (let i = 0; i < f.count; i++) reqs.push(makers[f.kind](i));
reqs.sort(() => 0.5 - Math.random());

const fwd = sandbox.replaceAll("\\", "/");
const rel = (s) => s.replace(/file:\/\/\/?/g, "").replaceAll("\\", "/").split(fwd).join(".");
const lines = [];
for (const req of reqs) {
  const base = { ts: new Date().toISOString(), service: "orderapi", request_id: reqId(), route: req.route };
  try {
    const r = handle(req);
    lines.push({ ...base, level: r.status >= 500 ? "ERROR" : r.status >= 400 ? "WARN" : "INFO", status: r.status, msg: "request completed" });
  } catch (e) {
    const { gatewayDown, ...payload } = req;
    lines.push({ ...base, level: "ERROR", status: 500, msg: "unhandled error", payload,
      error: { name: e.name, message: e.message, stack: rel(String(e.stack)).split("\n").slice(0, 6).join("\n") } });
  }
}
fs.appendFileSync(logFile, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
console.log(JSON.stringify({ burst: burst.id, lines: lines.length, errors: lines.filter((l) => l.level === "ERROR").length }));
