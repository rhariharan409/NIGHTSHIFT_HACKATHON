import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const eventsRoot = fileURLToPath(new URL("../", import.meta.url));
// Tirion: TIRION_BIN if set, else a usual install place, else "tirion" on PATH.
const tirionGuess = ["E:\\Tools\\Tirion\\tirion.exe", path.join(process.env.LOCALAPPDATA || "", "Programs", "tirion", "tirion.exe")];
export const tirion = process.env.TIRION_BIN || tirionGuess.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || "tirion";
export const omega = process.env.OMEGA_LAUNCHER || path.join(process.env.APPDATA || "", "npm", "node_modules", "@future-agi", "omega", "omega-launch.cjs");

// The six-source shift app: in the repo it is the repository root; in a local
// copy it can sit beside the desks as six-events/.
const sideBySide = path.join(eventsRoot, "six-events");
export const sixRoot = fs.existsSync(path.join(sideBySide, "shift", "run.ts")) ? sideBySide : path.resolve(eventsRoot, "..");
// Folder that holds a desk's runs/ (and its code).
// Session folders live in audit-logs/<yyyymmdd-hhmmss>. A caller names one by
// stamp or path; only a folder that really exists there is ever returned, so
// no argument can point a script anywhere else.
export const logsDir = path.join(eventsRoot, "audit-logs");
export function findSession(arg) {
  const want = path.basename(String(arg ?? ""));
  let stamp = null;
  try { stamp = fs.readdirSync(logsDir).find((d) => d === want && /^\d{8}-\d{6}$/.test(d)) ?? null; } catch { stamp = null; }
  return stamp ? { stamp, dir: path.join(logsDir, stamp) } : null;
}
// The session named on the command line, or audit-logs/CURRENT.
export function sessionFromArgs(argv = process.argv.slice(2)) {
  const named = argv.find((a) => !a.startsWith("--"));
  let current = "";
  try { current = fs.readFileSync(path.join(logsDir, "CURRENT"), "utf8").trim(); } catch { current = ""; }
  const s = findSession(named ?? current);
  if (!s) { console.error("No such session folder in audit-logs"); process.exit(2); }
  return s;
}
// Absolute paths for the programs the scripts start (never looked up on PATH).
export const nodeExe = process.execPath;
export const powershellExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export const tarExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
export const deskDir = (desk) => (desk === "six-events" ? sixRoot : path.join(eventsRoot, desk));
