#!/usr/bin/env node
// Night shift preflight: Tirion usage, Gemini key/quota per model, and the
// Omega <-> Tirion link. Prints a colour report; exits 1 if a link is down.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { tirion as TIRION, omega as OMEGA } from "./lib/paths.mjs";
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemma-4-31b-it"];
const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, b: (s) => `\x1b[1;36m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m` };

function run(cmd, args, { input, timeoutMs = 120000, cwd } = {}) {
  return new Promise((resolve) => {
    let out = "", err = "";
    const p = spawn(cmd, args, { windowsHide: true, cwd });
    const t = setTimeout(() => spawn(path.join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/PID", String(p.pid), "/T", "/F"]), timeoutMs);
    p.on("error", (error) => { clearTimeout(t); resolve({ code: -1, out, err: error.message }); });
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out, err }); });
    if (input !== undefined) { p.stdin.write(input); }
    p.stdin.end();
  });
}

function quotaStatus(text) {
  const daily = /per day limit exceeded|requests per day/i.test(text);
  const retry = (text.match(/retry in ([0-9hms.]+)/i) || [])[1];
  if (/RESOURCE_EXHAUSTED|exceeded your current quota|\b429\b/.test(text))
    return daily ? c.r(`DAILY QUOTA USED UP${retry ? ` (resets in ${retry.replace(/\.\d+s$/, "s")})` : ""}`) : c.y("RATE-LIMITED (per minute, recovers soon)");
  if (/high demand|UNAVAILABLE|\b503\b/.test(text)) return c.y("BUSY at Google right now (not your quota)");
  if (/API key not valid|PERMISSION_DENIED|UNAUTHENTICATED|\b401\b|\b403\b/.test(text)) return c.r("KEY REJECTED");
  if (/NOT_FOUND|no longer available/.test(text)) return c.d("not available to this key");
  return c.r("ERROR");
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-preflight-"));
const spec = path.join(work, "probe.json");
fs.writeFileSync(spec, JSON.stringify({ id: "probe", name: "Probe", instructions: "Answer with only what is requested.", model: "google:gemini-3.5-flash-lite" }));
let failures = 0;

console.log(c.b("\n=== 1. Tirion ==="));
console.log((await run(TIRION, ["--version"])).out.trim());
const prov = (await run(TIRION, ["providers", "list"])).out.split("\n").filter((l) => /^(name|google)\b/.test(l));
console.log(prov.join("\n"));

console.log(c.b("\n=== 2. Tirion model usage (all workspaces) ==="));
const sav = await run(TIRION, ["savings", "--by", "provider-model"], { timeoutMs: 60000 });
console.log((sav.out || sav.err).trim());
const sess = await run(TIRION, ["sessions", "list", "--all-workspaces", "--since", "24h"], { timeoutMs: 60000 });
console.log(c.d("\nSessions in the last 24 h:"));
console.log((sess.out || sess.err).trim().split("\n").slice(0, 25).join("\n"));

console.log(c.b("\n=== 3. Gemini API key: quota per model (one tiny request each, via Omega) ==="));
const usable = [];
for (const m of MODELS) {
  const r = await run(process.execPath, [OMEGA, "run", "--spec", spec, "--input", "Reply with only: OK", "--backend", "google", "--model", m, "--no-mcp"], { cwd: work, timeoutMs: 90000 });
  const ok = r.code === 0 && /OK/.test(r.out);
  if (ok) usable.push(m);
  console.log(`  ${m.padEnd(24)} ${ok ? c.g("OK - has quota") : quotaStatus(r.out + r.err)}`);
}
const keyVerdict = usable.length
  ? c.g(`Key is VALID and NOT fully exhausted: ${usable.length}/${MODELS.length} models answer.`)
  : c.r("Key has NO usable model right now (exhausted or rejected).");
console.log("\n  " + keyVerdict);
console.log(c.y("  Free tier = about 20 requests per model per day; one Tirion fix uses about 10."));
console.log(c.d("  New key: https://aistudio.google.com/apikey (a key in the SAME project shares the same quota;\n  enabling billing on the project is what lifts the limit). Store it with:\n    tirion auth set google      and      omega login google --api-key"));

console.log(c.b("\n=== 4. Connections ==="));
const lite = usable[0] ?? "gemini-3.5-flash-lite";
const om = await run(process.execPath, [OMEGA, "run", "--spec", spec, "--input", "Reply with only: OMEGA-OK", "--backend", "google", "--model", lite, "--no-mcp"], { cwd: work });
const omOk = om.code === 0 && /OMEGA-OK/.test(om.out);
console.log(`  Omega  -> Gemini (${lite})  ${omOk ? c.g("CONNECTED") : c.r("FAILED " + quotaStatus(om.out + om.err))}`);
const ti = await run(TIRION, ["-C", work, "--prompt", "Reply with only: TIRION-OK", "--build-provider-profile", "google", "--build-base-model", lite, "--ephemeral", "--quiet", "--timeout", "90"], { timeoutMs: 120000 });
const tiOk = ti.code === 0 && /TIRION-OK/.test(ti.out);
console.log(`  Tirion -> Gemini (${lite})  ${tiOk ? c.g("CONNECTED") : c.r("FAILED " + quotaStatus(ti.out + ti.err))}`);
const link = await run(process.execPath, [OMEGA, "subagent", "run", "--command", TIRION,
  "--arg=--prompt", "--arg=-", "--arg=--build-provider-profile", "--arg=google", "--arg=--build-base-model", `--arg=${lite}`, "--arg=--ephemeral", "--arg=--quiet",
  "--task", "Reply with only: TIRION-LINK-OK", "--json"], { cwd: work, timeoutMs: 150000 });
const linkOk = /TIRION-LINK-OK/.test(link.out);
console.log(`  Omega  -> Tirion (subagent)       ${linkOk ? c.g("CONNECTED") : c.r("FAILED " + quotaStatus(link.out + link.err))}`);
failures += [omOk, tiOk, linkOk].filter((x) => !x).length;

console.log(c.b("\n=== Result ==="));
console.log(failures === 0 ? c.g("  Omega and Tirion are connected and the Gemini key works.") : c.r(`  ${failures} connection check(s) failed; see above.`));
fs.rmSync(work, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
