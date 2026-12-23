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
export const deskDir = (desk) => (desk === "six-events" ? sixRoot : path.join(eventsRoot, desk));
