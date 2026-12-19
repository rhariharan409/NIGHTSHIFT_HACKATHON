import { test } from "node:test";
import assert from "node:assert/strict";
import demo from "./demo.json" with { type: "json" };
import { collect, review } from "./agents.js";
import { detect } from "./sources.js";
import { resources, compareSnapshots } from "./sources.js";
import { triage, drift, babysit } from "./detect.js";

test("alert retries count once and a resolution supersedes a firing event", () => {
  const alerts = demo.alerts.alerts.map((a) => ({
    ...a,
    status: "firing" as const,
  }));
  const result = triage({
    alerts: [...alerts, { ...alerts[0], status: "resolved" }],
  });
  assert.equal(result.length, 1);
  assert.match(result[0].evidence, /2 unique alerts, 1 firing/);
  assert.equal(
    triage({
      alerts: [...alerts, { ...alerts[0], startsAt: "2026-12-18T02:15:00Z" }],
    }).length,
    2,
  );
});

test("compare containers by name and distinguish missing deployments", () => {
  const desired = structuredClone(demo.drift[0]);
  desired.spec.template.spec.containers.push({
    name: "sidecar",
    image: "sidecar:v1",
  });
  const live = structuredClone(desired);
  live.spec.template.spec.containers.reverse();
  assert.deepEqual(drift(desired, live), []);
  live.spec.replicas = 0;
  live.spec.template.spec.containers[0].image = "sidecar:v2";
  assert.match(drift(desired, live)[0].evidence, /replicas 0 .*sidecar image/);
  assert.match(drift(desired, { items: [] })[0].evidence, /absent/);
});

test("PR checks only count failures on the current revision", () => {
  const { pr, checks } = demo.prs[0];
  assert.equal(babysit(pr, checks).length, 1);
  assert.deepEqual(
    babysit(pr, [
      { ...checks[0], head_sha: "old" },
      { ...checks[0], conclusion: null },
    ]),
    [],
  );
});

test("separate clusters and rank by active severity only", () => {
  const base = demo.alerts.alerts[0];
  const alerts = [
    { ...base, status: "resolved" as const },
    {
      ...base,
      status: "firing" as const,
      fingerprint: "low",
      labels: { ...base.labels, severity: "warning" },
    },
    {
      ...base,
      status: "firing" as const,
      fingerprint: "urgent",
      labels: { ...base.labels, cluster: "east" },
    },
  ];
  const result = triage({ alerts });
  assert.equal(result.length, 2);
  assert.match(result[0].title, /east.*critical/);
  assert.match(result[1].title, /warning/);
  assert.throws(() => triage({ alerts }, 0));
});

test("HPA owns replicas while resource requests remain reviewable across YAML documents", () => {
  const deployment = demo.drift[0];
  const desired = resources(
    JSON.stringify(deployment) +
      "\n---\n" +
      JSON.stringify({ ...deployment, metadata: { name: "other" } }),
  );
  const live = resources(
    JSON.stringify(demo.drift[1]) +
      "\n---\nkind: HorizontalPodAutoscaler\nmetadata: {name: scale}\nspec:\n  scaleTargetRef: {kind: Deployment, name: checkout}",
  );
  const result = compareSnapshots(desired, live);
  assert.equal(result.length, 1);
  assert.match(result[0].title, /other/);
  const make = (cpu: string, memory: string) => ({
    ...deployment,
    spec: {
      template: {
        spec: {
          containers: [
            {
              name: "checkout",
              image: "checkout:v1",
              resources: { requests: { cpu, memory } },
            },
          ],
        },
      },
    },
  });
  assert.deepEqual(drift(make("1", "1Gi"), make("1000m", "1024Mi")), []);
  assert.match(
    drift(make("1", "1Gi"), make("500m", "1Gi"))[0].evidence,
    /requests.cpu/,
  );
  assert.throws(() => resources("invalid: snapshot"));
  assert.throws(() =>
    resources(
      JSON.stringify({ kind: "List", items: [deployment, deployment] }),
    ),
  );
});

test("a newer successful retry supersedes failure from the same app only", () => {
  const { pr, checks } = demo.prs[0];
  const old = { ...checks[0], id: 1, app: { id: 22 } };
  const retry = { ...old, id: 2, conclusion: "success" };
  assert.deepEqual(babysit(pr, [retry, old]), []);
  assert.equal(babysit(pr, [retry, { ...old, app: { id: 33 } }]).length, 1);
});

test("Omega receipts cover all detectors and their reviews", async () => {
  for (const source of ["drift", "prs", "alerts", "techdebt", "deps", "flaky"] as const) {
    const detected = await collect(source, false);
    assert.equal(detected.tool, "watch_" + source);
    assert.equal(detected.data.length, 1);
    const reviewed = await review(source, detected.data[0], false);
    assert.equal(reviewed.tool, "review_" + source);
    assert.notEqual(detected.runId, reviewed.runId);
    assert.match(reviewed.data, /Runbook|reconciliation|CI review/);
  }
});

test("GitHub commit statuses count and an advanced head discards stale results", async (t) => {
  const repo = process.env.SHIFT_REPO;
  process.env.SHIFT_REPO = "example/demo";
  t.after(() => {
    if (repo === undefined) delete process.env.SHIFT_REPO;
    else process.env.SHIFT_REPO = repo;
  });
  const pr = demo.prs[0].pr;
  let head = pr.head;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("/pulls?")) return Response.json([pr]);
    if (url.includes("check-runs")) return Response.json({ check_runs: [] });
    if (url.includes("/status?"))
      return Response.json({
        sha: pr.head.sha,
        statuses: [{ state: "failure", context: "SonarQube" }],
      });
    return Response.json({ state: "open", head });
  });
  const results = await detect("prs", true);
  assert.match(results[0].action, /quality conditions/);
  head = { sha: "newer" };
  assert.deepEqual(await detect("prs", true), []);
});
