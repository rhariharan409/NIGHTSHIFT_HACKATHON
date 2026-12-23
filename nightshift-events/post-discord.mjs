#!/usr/bin/env node
// Posts a session's MORNING-REPORT.md to a Discord channel through a webhook,
// with the report attached as a file. The supervisor calls this at the end of
// every session; you can also run it by hand:
//
//   node post-discord.mjs <session>            e.g. 20261223-104723
//   node post-discord.mjs <session> --dry-run  print the messages, send nothing
//
// The webhook URL is a secret. It is read from NIGHTSHIFT_DISCORD_WEBHOOK or
// from %USERPROFILE%\.nightshift\discord-webhook, and never printed or logged.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NS = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const name = args.find((a) => !a.startsWith("--"));
if (!name) { console.error("usage: node post-discord.mjs <session> [--dry-run]"); process.exit(2); }
const session = fs.existsSync(name) ? path.resolve(name) : path.join(NS, "audit-logs", name);
const reportFile = path.join(session, "MORNING-REPORT.md");
if (!fs.existsSync(reportFile)) { console.error(`no MORNING-REPORT.md in ${session}`); process.exit(2); }

function webhook() {
  const env = process.env.NIGHTSHIFT_DISCORD_WEBHOOK?.trim();
  if (env) return env;
  const f = path.join(os.homedir(), ".nightshift", "discord-webhook");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : "";
}
const url = webhook();
const valid = /^https:\/\/(?:canary\.|ptb\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(url);
if (!dry && !valid) {
  console.log("Discord: no webhook configured (NIGHTSHIFT_DISCORD_WEBHOOK or ~/.nightshift/discord-webhook); nothing sent.");
  process.exit(0);
}

// Discord markdown has no tables or "# " headings in older clients: keep it readable.
const md = fs.readFileSync(reportFile, "utf8")
  .replace(/^# (.+)$/m, "## 🌙 $1")
  .replace(/^## (?!🌙)(.+)$/gm, "**__$1__**");

// Split on lines into messages under Discord's 2000-character limit.
const chunks = [];
let cur = "";
for (const line of md.split("\n")) {
  const piece = line.length > 1900 ? line.slice(0, 1897) + "..." : line;
  if ((cur + "\n" + piece).length > 1900) { chunks.push(cur); cur = piece; }
  else cur = cur ? cur + "\n" + piece : piece;
}
if (cur.trim()) chunks.push(cur);

if (dry) {
  chunks.forEach((c, i) => console.log(`----- message ${i + 1}/${chunks.length} (${c.length} chars)\n${c}`));
  console.log(`----- then MORNING-REPORT.md attached as a file. Webhook configured: ${valid ? "yes" : "no"}`);
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function send(body, isForm) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url + "?wait=true", isForm ? { method: "POST", body } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return res.json();
    if (res.status === 429) { const j = await res.json().catch(() => ({})); await sleep(Math.ceil((j.retry_after ?? 2) * 1000)); continue; }
    throw new Error(`Discord answered ${res.status}`);
  }
  throw new Error("Discord kept rate-limiting");
}

const ids = [];
for (const c of chunks) {
  const m = await send({ username: "Night Shift", content: c, allowed_mentions: { parse: [] } });
  ids.push(m.id);
  await sleep(600);
}
const form = new FormData();
form.append("payload_json", JSON.stringify({ username: "Night Shift", content: `Full report and logs: session \`${path.basename(session)}\``, allowed_mentions: { parse: [] } }));
form.append("files[0]", new Blob([fs.readFileSync(reportFile)], { type: "text/markdown" }), `MORNING-REPORT-${path.basename(session)}.md`);
const last = await send(form, true);
ids.push(last.id);
// The webhook itself says which server and channel it posts to.
const info = await fetch(url).then((r) => r.json()).catch(() => ({}));
const channel = last.channel_id ?? info.channel_id;
const guild = info.guild_id ?? last.guild_id ?? "@me";
const link = `https://discord.com/channels/${guild}/${channel}/${ids[0]}`;
fs.writeFileSync(path.join(session, "DISCORD.txt"), `Morning report posted to Discord at ${new Date().toISOString()}\n${ids.length} message(s); first message: ${link}\n`);
console.log(`Discord: posted ${ids.length} message(s). First message: ${link}`);
