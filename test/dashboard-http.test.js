import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";

test("301 runs page without duplicates and metric drill-downs use the summary snapshot", { timeout: 15_000 }, async (t) => {
  const app = spawn(process.execPath, ["server.js"], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: "0", BASE_PATH: "/delivery", DELIVERY_INGEST_SECRET: "local-fixture" }
  });
  t.after(async () => { if (app.exitCode === null && app.signalCode === null) { app.kill(); await once(app, "exit"); } });
  const logs = createInterface({ input: app.stdout });
  const [line] = await once(logs, "line");
  const base = `http://127.0.0.1:${JSON.parse(line).port}/delivery`;
  const body = { pipeline: { id: "1", project: "storefront", status: "success", startedAt: "2026-12-01T00:00:00Z" } };
  const ingest = (pipeline) => fetch(`${base}/api/ingest/example`, {
    method: "POST", headers: { "content-type": "application/json", "x-delivery-secret": "local-fixture" }, body: JSON.stringify({ pipeline })
  });
  const get = async (path) => {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  for (let start = 1; start <= 301; start += 25) {
    await Promise.all(Array.from({ length: Math.min(25, 302 - start) }, async (_, index) => {
      const id = start + index;
      const pipeline = { ...body.pipeline, id: String(id), status: ["success", "failed", "queued", "canceled", "skipped"][id % 5], failedTests: id % 9 === 0 ? 2 : 0 };
      if (id === 301) pipeline.productionDeployments = [{ id: "prod-1", deployedAt: pipeline.startedAt, failed: true }];
      const response = await ingest(pipeline);
      assert.equal(response.status, 202);
      await response.json();
    }));
  }
  const summary = await get("/api/summary?includePipelines=1");
  const snapshot = summary.pipelineSnapshot;
  assert.equal(summary.metrics.total, 301);
  assert.equal(summary.metrics.successful, 60);
  assert.equal(summary.metrics.failed, 61);
  assert.equal(summary.metrics.decisive, 121);
  assert.equal(summary.metrics.dora.changeFailureRate, 100);
  const first = summary.firstPage;
  assert.equal(first.snapshot, snapshot);
  assert.equal(first.total, 301);
  const query = (params) => get(`/api/pipelines?snapshot=${snapshot}&${params}`);
  const [second, third, last] = await Promise.all([2, 3, 4].map((page) => query(`page=${page}&limit=100`)));
  assert.deepEqual([first, second, third, last].map((page) => page.items.length), [100, 100, 100, 1]);
  assert.equal(new Set([first, second, third, last].flatMap((page) => page.items.map(({ id }) => id))).size, 301);
  assert.equal(last.hasNext, false);
  const [blocked, failures, successes, change, search] = await Promise.all([
    query("metric=blocked"), query("metric=failed"), query("metric=success"), query("metric=change-failed"), query("search=example-storefront-301")
  ]);
  assert.equal(blocked.total, summary.metrics.policyBlocked);
  assert.ok(blocked.items.every((row) => !row.policy.allowed));
  assert.equal(failures.total, summary.metrics.failed);
  assert.ok(failures.items.every((row) => row.status === "failed"));
  assert.equal(successes.total, summary.metrics.successful);
  assert.equal(change.items[0].productionDeployments[0].id, "prod-1");
  assert.equal(search.total, 1);

  const updated = await ingest({ ...body.pipeline, id: "301", updatedAt: "2026-12-01T02:00:00Z" });
  assert.equal(updated.status, 202);
  await updated.json();
  const refreshed = await get("/api/summary");
  assert.notEqual(refreshed.pipelineSnapshot, snapshot);
  assert.equal(refreshed.metrics.successful, 61);
  assert.deepEqual((await query("page=4")).items, last.items);
  assert.equal((await fetch(`${base}/api/pipelines?snapshot=expired`)).status, 409);
  assert.match(await (await fetch(base)).text(), /src="\/delivery\/app\.js"/);
});

test("pipeline job details are retrievable by pipeline identity", { timeout: 15_000 }, async (t) => {
  const app = spawn(process.execPath, ["server.js"], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: "0" }
  });
  t.after(async () => { if (app.exitCode === null && app.signalCode === null) { app.kill(); await once(app, "exit"); } });
  const logs = createInterface({ input: app.stdout });
  const [line] = await once(logs, "line");
  const base = `http://127.0.0.1:${JSON.parse(line).port}`;
  const summary = await (await fetch(`${base}/api/summary?includePipelines=1`)).json();
  const pipeline = summary.firstPage.items.find((item) => item.id === "pipe-1841");
  assert.ok(pipeline);
  const response = await fetch(`${base}/api/jobs?pipelineId=${encodeURIComponent(pipeline.pipelineId ?? pipeline.id)}&page=1&limit=100`);
  assert.equal(response.status, 200);
  const jobs = await response.json();
  assert.equal(jobs.total, 2);
  assert.deepEqual(jobs.items.map(({ id }) => id).sort(), ["job-101", "job-102"]);
});

test("SSO protects the dashboard and exposes both OpenShift and OIDC sign-in methods", { timeout: 15_000 }, async (t) => {
  const app = spawn(process.execPath, ["server.js"], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: "0", BASE_PATH: "/delivery", SSO_ENABLED: "true", SSO_REQUIRED: "true", SSO_PROVIDERS: "openshift,oidc", SSO_SESSION_SECRET: "test-session-secret-for-pipeline-atlas", SSO_SECURE_COOKIE: "false", SSO_OIDC_ISSUER: "https://sso.example.test" }
  });
  t.after(async () => { if (app.exitCode === null && app.signalCode === null) { app.kill(); await once(app, "exit"); } });
  const logs = createInterface({ input: app.stdout });
  const [line] = await once(logs, "line");
  const base = `http://127.0.0.1:${JSON.parse(line).port}/delivery`;
  const session = await fetch(`${base}/api/auth/session`);
  assert.equal(session.status, 200);
  assert.deepEqual((await session.json()).providers, ["openshift", "oidc"]);
  assert.equal((await fetch(`${base}/api/summary`)).status, 401);
  const landing = await fetch(base, { redirect: "manual" });
  assert.equal(landing.status, 302);
  assert.match(landing.headers.get("location"), /\/delivery\/login/);
  const login = await (await fetch(`${base}/login`)).text();
  assert.match(login, /Continue with OpenShift/);
  assert.match(login, /provider=oidc/);
});
