import { parseAllDocuments } from "yaml";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Deployment } from "./detect.js";
import { readFile } from "node:fs/promises";
import { babysit, drift, triage, type Pull, type Check } from "./detect.js";
import { techDebt } from "./scenarios/techdebt.js";
import { deps } from "./scenarios/deps.js";
import { flaky } from "./scenarios/flaky.js";
import demo from "./demo.json" with { type: "json" };

export type Source = "alerts" | "drift" | "prs" | "techdebt" | "deps" | "flaky";
const env = process.env;
async function read(path?: string) {
  if (!path) throw Error("Missing snapshot path");
  return JSON.parse(await readFile(path, "utf8"));
}

type Resource = {
  kind: string;
  metadata: { namespace?: string; name: string };
  spec: unknown;
};
type Autoscaler = Resource & {
  spec: { scaleTargetRef: { kind: string; name: string } };
};
export function resources(raw: string): Resource[] {
  let valid = false;
  const result = parseAllDocuments(raw).flatMap((doc) => {
    if (doc.errors.length) throw Error("Invalid Kubernetes YAML");
    const data = doc.toJS({ maxAliasCount: 50 });
    if (!data) return [];
    if (typeof data.kind !== "string") throw Error("Missing resource kind");
    const entries = data.kind.endsWith("List") ? data.items : [data];
    if (!Array.isArray(entries)) throw Error("Invalid Kubernetes list");
    const selected = entries.filter((r) =>
      ["Deployment", "HorizontalPodAutoscaler"].includes(r.kind),
    );
    if (
      selected.length ||
      (entries.length === 0 && ["List", "DeploymentList"].includes(data.kind))
    )
      valid = true;
    return selected;
  });
  if (!valid) throw Error("No Kubernetes snapshot");
  const names = new Set<string>();
  for (const r of result) {
    const id = [
      r.kind,
      r.metadata.namespace ?? "default",
      r.metadata.name,
    ].join("/");
    if (!r.metadata.name || names.has(id))
      throw Error("Invalid or duplicate resource");
    names.add(id);
    if (r.kind === "Deployment" && !r.spec?.template?.spec?.containers?.length)
      throw Error("Invalid Deployment");
  }
  return result;
}

export function compareSnapshots(desired: Resource[], observed: Resource[]) {
  const targets = desired.filter((d) => d.kind === "Deployment");
  if (!targets.length) throw Error("No desired Deployments");
  const items = observed.filter((d) => d.kind === "Deployment") as Deployment[];
  return targets.flatMap((target) => {
    const scaled = observed
      .filter((r): r is Autoscaler => r.kind === "HorizontalPodAutoscaler")
      .some(
        (resource) =>
          (resource.metadata.namespace ?? "default") ===
            (target.metadata.namespace ?? "default") &&
          resource.spec.scaleTargetRef?.kind === "Deployment" &&
          resource.spec.scaleTargetRef.name === target.metadata.name,
      );
    return drift(target as Deployment, { items }, scaled);
  });
}

async function deployments() {
  if (!env.SHIFT_DESIRED) throw Error("Missing desired state");
  const desired = resources(await readFile(env.SHIFT_DESIRED, "utf8"));
  if (env.SHIFT_CONTEXT && env.SHIFT_LIVE)
    throw Error("Choose one observed source");
  let snapshot: string;
  if (env.SHIFT_CONTEXT) {
    const result = await promisify(execFile)(
      "kubectl",
      [
        "--context",
        env.SHIFT_CONTEXT,
        "get",
        "deployments,hpa",
        "--all-namespaces",
        "-o",
        "json",
      ],
      { timeout: 30000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
    );
    snapshot = result.stdout;
  } else {
    if (!env.SHIFT_LIVE) throw Error("Missing observed state");
    snapshot = await readFile(env.SHIFT_LIVE, "utf8");
  }
  const observed = resources(snapshot);

  return compareSnapshots(desired, observed);
}

async function github(path: string) {
  const repo = env.SHIFT_REPO;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw Error("Invalid SHIFT_REPO");
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  if (env.GITHUB_TOKEN) headers.Authorization = "Bearer " + env.GITHUB_TOKEN;
  const response = await fetch("https://api.github.com/repos/" + repo + path, {
    headers,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error("GitHub HTTP " + response.status);
  return response.json();
}

async function pullRequests() {
  const findings = [];
  for (let page = 1; ; page++) {
    const pulls: Pull[] = await github(
      "/pulls?state=open&per_page=100&page=" + page,
    );
    for (const pr of pulls) {
      const checks: Check[] = [];
      for (let i = 1; ; i++) {
        const result = await github(
          "/commits/" +
            pr.head.sha +
            "/check-runs?filter=latest&per_page=100&page=" +
            i,
        );
        checks.push(...result.check_runs);
        if (result.check_runs.length < 100) break;
      }
      for (let i = 1; ; i++) {
        const statuses = await github(
          "/commits/" + pr.head.sha + "/status?per_page=100&page=" + i,
        );
        for (const status of statuses.statuses) {
          checks.push({
            name: status.context,
            head_sha: statuses.sha,
            conclusion: ["failure", "error"].includes(status.state)
              ? "failure"
              : status.state,
            app: { id: -1 },
            html_url: status.target_url,
            output: { title: status.description },
          });
        }
        if (statuses.statuses.length < 100) break;
      }
      const failures = babysit(pr, checks);
      if (failures.length) {
        const current = await github("/pulls/" + pr.number);
        if (current.state === "open" && current.head.sha === pr.head.sha)
          findings.push(...failures);
      }
    }
    if (pulls.length < 100) return findings;
  }
}

export async function detect(source: Source, live: boolean) {
  switch (source) {
    case "alerts":
      return triage(
        live ? await read(env.SHIFT_ALERTS) : demo.alerts,
        Number(env.SHIFT_WINDOW_MINUTES ?? 15),
      );
    case "drift":
      return live ? deployments() : drift(demo.drift[0], demo.drift[1]);
    case "prs":
      return live
        ? pullRequests()
        : demo.prs.flatMap(({ pr, checks }) => babysit(pr, checks));
    case "techdebt":
      return techDebt(live);
    case "deps":
      return deps(live);
    case "flaky":
      return flaky(live);
  }
}

export async function qualityGate() {
  if (!env.SONAR_PROJECT) return "unverified";
  const query = new URLSearchParams({
    projectKey: env.SONAR_PROJECT,
    branch: "main",
  });
  const response = await fetch(
    "https://sonarcloud.io/api/qualitygates/project_status?" + query,
    {
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) return "unavailable";
  return (await response.json()).projectStatus.status as string;
}
