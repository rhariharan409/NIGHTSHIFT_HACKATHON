import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Finding } from "../detect.js";
import demo from "../demo.json" with { type: "json" };

const exec = promisify(execFile);

function parseSemver(v: string): [number, number, number] {
  const m = String(v).replace(/^v/, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function classifyUpdate(current: string, latest: string): "patch" | "minor" | "major" | "none" {
  const [cMaj, cMin, cPat] = parseSemver(current);
  const [lMaj, lMin, lPat] = parseSemver(latest);
  if (lMaj > cMaj) return "major";
  if (lMin > cMin) return "minor";
  if (lPat > cPat) return "patch";
  return "none";
}

export function parseDepsOutputs(outdatedStdout: string, auditStdout: string): Finding[] {
  let outdatedJson: Record<string, any> = {};
  try {
    if (outdatedStdout.trim()) outdatedJson = JSON.parse(outdatedStdout);
  } catch {}

  let auditJson: any = {};
  try {
    if (auditStdout.trim()) auditJson = JSON.parse(auditStdout);
  } catch {}

  const vulns = auditJson.vulnerabilities || {};
  const findings: Finding[] = [];
  const processed = new Set<string>();

  for (const [pkg, info] of Object.entries(outdatedJson)) {
    processed.add(pkg);
    const current = (info as any).current || "0.0.0";
    const latest = (info as any).latest || current;
    const updateType = classifyUpdate(current, latest);
    const pkgVuln = vulns[pkg];
    const vulnSeverity = pkgVuln ? pkgVuln.severity : "none";

    const isRisky = updateType === "major" || (vulnSeverity && ["high", "critical", "moderate"].includes(vulnSeverity));
    const action = isRisky
      ? "Risky: major update, review changelog"
      : "Safe: apply patch/minor update";

    const evidence = `current: ${current}, latest: ${latest} (${updateType}), vulnerability: ${vulnSeverity}`;
    findings.push({
      key: JSON.stringify([pkg, current, latest, updateType, vulnSeverity]),
      title: "Dependency: " + pkg,
      evidence,
      action,
    });
  }

  for (const [pkg, pkgVuln] of Object.entries(vulns)) {
    if (processed.has(pkg)) continue;
    const severity = (pkgVuln as any).severity || "unknown";
    const action = ["high", "critical", "moderate"].includes(severity)
      ? "Risky: major update, review changelog"
      : "Safe: apply patch/minor update";
    const evidence = `vulnerability severity: ${severity}`;
    findings.push({
      key: JSON.stringify([pkg, severity]),
      title: "Dependency: " + pkg,
      evidence,
      action,
    });
  }

  return findings;
}

export async function deps(live: boolean): Promise<Finding[]> {
  if (!live) {
    return demo.deps;
  }

  let outdatedStdout = "";
  try {
    const { stdout } = await exec("npm", ["outdated", "--json"], { windowsHide: true });
    outdatedStdout = stdout;
  } catch (err: any) {
    if (err.stdout) outdatedStdout = err.stdout;
  }

  let auditStdout = "";
  try {
    const { stdout } = await exec("npm", ["audit", "--json"], { windowsHide: true });
    auditStdout = stdout;
  } catch (err: any) {
    if (err.stdout) auditStdout = err.stdout;
  }

  return parseDepsOutputs(outdatedStdout, auditStdout);
}
