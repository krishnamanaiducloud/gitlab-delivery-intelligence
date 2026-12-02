import test from "node:test";
import assert from "node:assert/strict";
import { buildDashboard, buildDemoWorkspace, calculateRisk, demoPipelines } from "../src/domain.js";

test("high-risk pipelines expose the reasons behind their score", () => {
  const risk = calculateRisk(demoPipelines[4]);
  assert.equal(risk.level, "high");
  assert.ok(risk.score >= 70);
  assert.match(risk.reasons.join(" "), /critical vulnerability/);
  assert.match(risk.recommendation, /Hold promotion/);
});

test("low-risk pipelines remain eligible for normal controls", () => {
  const risk = calculateRisk(demoPipelines[0]);
  assert.equal(risk.level, "low");
  assert.match(risk.recommendation, /Safe to continue/);
});

test("dashboard groups repeated failure signatures", () => {
  const dashboard = buildDashboard(demoPipelines);
  assert.equal(dashboard.failureClusters[0].signature, "browser-contract / checkout-total");
  assert.equal(dashboard.failureClusters[0].count, 2);
  assert.equal(dashboard.metrics.completed, 5);
  assert.equal(dashboard.metrics.riskAlerts, 2);
  assert.equal(dashboard.metrics.medianDurationSec, 516);
  assert.equal(dashboard.metrics.deployments, 2);
});

test("workspace includes the GitLab dashboard feature collections", () => {
  const workspace = buildDemoWorkspace(demoPipelines);
  assert.equal(workspace.projects.length, 4);
  assert.equal(workspace.schedules.length, 3);
  assert.equal(workspace.branches.length, 5);
  assert.equal(workspace.jobs.length, 4);
  assert.equal(workspace.artifacts.length, 3);
});

test("dashboard summary stays correct at a 301-pipeline workspace size", () => {
  const scaled = Array.from({ length: 301 }, (_, index) => ({
    ...demoPipelines[index % demoPipelines.length],
    id: `scaled-${index}`,
    project: `service-${index % 24}`
  }));
  const dashboard = buildDashboard(scaled);
  assert.equal(dashboard.pipelines.length, 301);
  assert.equal(dashboard.metrics.completed + dashboard.metrics.active, 301);
  assert.ok(Number.isFinite(dashboard.metrics.medianDurationSec));
  assert.ok(dashboard.metrics.riskAlerts > 0);
  assert.ok(dashboard.metrics.policyBlocked > 0);
});
