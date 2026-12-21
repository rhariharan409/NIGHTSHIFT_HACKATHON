export type Finding = {
  title: string;
  evidence: string;
  action: string;
  key: string;
};
type Alert = {
  labels: Record<string, string>;
  startsAt: string;
  fingerprint?: string;
  status: "firing" | "resolved";
};

export function triage(
  { alerts }: { alerts: Alert[] },
  minutes = 15,
): Finding[] {
  if (!Number.isFinite(minutes) || minutes <= 0)
    throw Error("Invalid alert window");
  const unique = new Map<string, Alert>();
  for (const alert of alerts) {
    if (
      !Number.isFinite(Date.parse(alert.startsAt)) ||
      !alert.labels.alertname ||
      !["resolved", "firing"].includes(alert.status)
    )
      throw Error("Invalid alert");
    const id = JSON.stringify([
      alert.labels.cluster,
      alert.labels.namespace,
      alert.labels.environment,
      alert.labels.service,
      alert.labels.alertname,
      alert.fingerprint || Object.entries(alert.labels).sort(([a], [b]) => a.localeCompare(b, "en")),
      Date.parse(alert.startsAt),
    ]);
    if (unique.get(id)?.status !== "resolved") unique.set(id, alert);
  }
  const groups = new Map<string, Alert[][]>();
  for (const alert of [...unique.values()].sort(
    (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
  )) {
    const { service, environment, alertname } = alert.labels;
    const name = [
      service || "unknown service",
      environment || "unknown environment",
      ...[alert.labels.cluster, alert.labels.namespace].filter(Boolean),
      alertname,
    ].join(" / ");
    const windows = groups.get(name) ?? [];
    const current = windows.at(-1);
    if (
      current &&
      Date.parse(alert.startsAt) - Date.parse(current[0].startsAt) <
        minutes * 60000
    )
      current.push(alert);
    else windows.push([alert]);
    groups.set(name, windows);
  }
  const levels = ["info", "warning", "error", "critical"];
  const incidents = [...groups].flatMap(([name, windows]) =>
    windows.map((group) => {
      const active = group.filter((a) => a.status === "firing");
      const firing = active.length;
      const rank = active.reduce(
        (max, a) =>
          Math.max(max, levels.indexOf(a.labels.severity?.toLowerCase())),
        -1,
      );
      const severity = levels[rank] ?? "unknown";
      const affected = [
        ...new Set(
          active.map((a) => a.labels.pod || a.labels.instance).filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b, "en"));
      const first = group[0].startsAt;
      const last = group.at(-1)!.startsAt;
      return {
        rank: firing ? rank : -2,
        key: JSON.stringify([
          name,
          first,
          last,
          severity,
          group.length,
          firing,
        ]),
        title:
          "Service " +
          name.replace(" / ", " / environment ") +
          " (" +
          (firing ? severity : "resolved") +
          ")",
        evidence:
          group.length +
          " unique alerts, " +
          firing +
          " firing, " +
          first +
          " to " +
          last +
          (affected.length
            ? " · affected: " + affected.slice(0, 8).join(", ")
            : ""),
        action: firing
          ? (rank === 3 ? "Escalate to the on-call engineer. " : "") +
            alertRunbook(name)
          : "Record recovery.",
      };
    }),
  );
  return incidents
    .sort((a, b) => b.rank - a.rank)
    .map(({ rank, ...incident }) => incident);
}

function alertRunbook(name: string) {
  if (/latency|slow|timeout/i.test(name))
    return "Compare p95 latency with the previous deployment, check upstream timeouts and replica saturation. Verify latency stays below the alert threshold for two windows.";
  if (/memory|oom/i.test(name))
    return "Compare working set with limits and inspect restart counts. Verify memory stabilizes after remediation.";
  if (/error|5xx/i.test(name))
    return "Group errors by route and release. Check dependency health and confirm error rates recover.";
  return "Check service health, deployment changes and capacity. Verify recovery against the alert threshold.";
}

export type Deployment = {
  kind: string;
  metadata: { name: string; namespace?: string };
  spec: {
    replicas?: number;
    template: {
      spec: {
        containers: {
          name: string;
          image: string;
          resources?: Record<string, Record<string, string | number>>;
        }[];
      };
    };
  };
};
function identity(d: Deployment) {
  if (d.kind !== "Deployment" || !d.metadata.name)
    throw Error("Expected a Deployment");
  return (d.metadata.namespace || "default") + "/" + d.metadata.name;
}

export function drift(
  desired: Deployment,
  live: Deployment | { items: Deployment[] },
  autoscaled = false,
): Finding[] {
  const name = identity(desired);
  const actual = ("items" in live ? live.items : [live]).find(
    (d) => identity(d) === name,
  );
  const changes: string[] = [];
  if (!actual) changes.push("Deployment absent from snapshot");
  else {
    const replicas = desired.spec.replicas;
    if (
      !autoscaled &&
      replicas !== undefined &&
      replicas !== (actual.spec.replicas ?? 1)
    )
      changes.push(
        "replicas " + (actual.spec.replicas ?? 1) + " → " + replicas,
      );
    for (const c of desired.spec.template.spec.containers) {
      const match = actual.spec.template.spec.containers.find(
        (other) => other.name === c.name,
      );
      if (!match) {
        changes.push(c.name + " container missing");
        continue;
      }
      if (c.image && c.image !== match.image)
        changes.push(
          c.name + " image " + (match?.image ?? "missing") + " → " + c.image,
        );
      for (const field of ["limits", "requests"]) {
        for (const [resource, expected] of Object.entries(
          c.resources?.[field] ?? {},
        )) {
          const observed = match.resources?.[field]?.[resource];
          if (
            observed === undefined ||
            quantity(expected) !== quantity(observed)
          )
            changes.push(
              c.name +
                " " +
                field +
                "." +
                resource +
                " " +
                (observed ?? "missing") +
                " → " +
                expected,
            );
        }
      }
    }
  }
  return changes.length
    ? [
        {
          key: JSON.stringify([name, changes]),
          title: name + " configuration drift",
          evidence: "Observed → desired (Git): " + changes.join(", "),
          action:
            "Confirm desired state and autoscaling policy. Review a reconciliation PR before rollout.",
        },
      ]
    : [];
}

function quantity(value: string | number) {
  const units: Record<string, number> = {
    n: 1e-9,
    u: 1e-6,
    m: 1e-3,
    k: 1e3,
    M: 1e6,
    G: 1e9,
    T: 1e12,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
  };
  const match = String(value).match(/^(\d+(?:\.\d+)?|\.\d+)([A-Za-z]*)$/);
  if (!match || (match[2] && !Object.hasOwn(units, match[2])))
    return String(value);
  return (Number(match[1]) * (units[match[2]] ?? 1)).toPrecision(14);
}

export type Pull = { number: number; head: { sha: string }; html_url: string };
export type Check = {
  name: string;
  conclusion: string | null;
  head_sha: string;
  output?: { title?: string };
  html_url?: string;
  app?: { id: number };
  id?: number;
};
function checkAdvice(name: string, conclusion: string | null) {
  if (conclusion === "timed_out")
    return "Inspect slow steps and runner capacity before retrying.";
  if (conclusion === "action_required")
    return "Check the run for required maintainer approval.";
  if (conclusion === "startup_failure")
    return "Inspect workflow setup, dependency versions and the runner image.";
  if (/sonar|quality gate/i.test(name))
    return "Check the SonarQube analysis for this revision and resolve failed quality conditions.";
  if (/lint|format/i.test(name))
    return "Run the project formatter and linter locally, then review the minimal diff.";
  if (/install|dependenc/i.test(name))
    return "Verify package registry connectivity and check for lockfile inconsistencies.";
  if (/type.?check|tsc/i.test(name))
    return "Reproduce compiler diagnostics and verify type definitions in changed files.";
  if (/test/i.test(name))
    return "Isolate the first failing assertion and compare with the base revision.";
  return "Review the specific step log for exit codes and error messages. Reproduce on this revision.";
}
export function babysit(pr: Pull, checks: Check[]): Finding[] {
  const latest = new Map<string, Check>();
  for (const check of checks) {
    if (check.head_sha !== pr.head.sha) continue;
    const key = JSON.stringify([check.app?.id, check.name]);
    if ((latest.get(key)?.id ?? -1) < (check.id ?? 0)) latest.set(key, check);
  }
  const failed = [...latest.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter(
      (c) =>
        c.head_sha === pr.head.sha &&
        ["failure", "timed_out", "action_required", "startup_failure"].includes(
          c.conclusion ?? "",
        ),
    );
  if (!failed.length) return [];
  return [
    {
      key: JSON.stringify([
        pr.html_url,
        pr.head.sha,
        failed.map((c) => c.name).sort((a, b) => a.localeCompare(b, "en")),
      ]),
      title: "PR #" + pr.number + " · " + failed.map((c) => c.name).join(", "),
      evidence: [
        pr.html_url,
        pr.head.sha,
        ...failed.map((c) =>
          [c.name, c.conclusion, c.output?.title?.slice(0, 300), c.html_url]
            .filter(Boolean)
            .join(" · "),
        ),
      ]
        .filter(Boolean)
        .join(" "),
      action: failed
        .map((c) => c.name + ": " + checkAdvice(c.name, c.conclusion))
        .join("\n"),
    },
  ];
}
