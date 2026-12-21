import path from "node:path";
import { fileURLToPath } from "node:url";

export const eventsRoot = fileURLToPath(new URL("../", import.meta.url));
export const tirion = process.env.TIRION_BIN || "tirion";
export const omega = process.env.OMEGA_LAUNCHER || path.join(process.env.APPDATA || "", "npm", "node_modules", "@future-agi", "omega", "omega-launch.cjs");
