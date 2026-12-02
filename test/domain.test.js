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

test("CI rates use decisive outcomes and the median ignores missing durations", () => {
  const outcomes = ["success", "FAILURE", "canceled", "queued", "unknown", "skipped"];
  const dashboard = buildDashboard(outcomes.map((status, index) => ({
    ...demoPipelines[0],
    id: String(index),
    status,
    durationSec: [10, 20, 0, 99, 99, 0][index]
  })));
  assert.equal(dashboard.metrics.total, 6);
  assert.equal(dashboard.metrics.active, 1);
  assert.equal(dashboard.metrics.decisive, 2);
  assert.equal(dashboard.metrics.successRate, 50);
  assert.equal(dashboard.metrics.pipelineFailureRate, 50);
  assert.equal(dashboard.metrics.medianDurationSec, 15);
  assert.equal(dashboard.metrics.dora.changeFailureRate, null);
});

test("change failure uses unique production deployment outcomes", () => {
  const initial = { id: "release-1", deployedAt: "2026-12-01T00:00:00Z", failed: true };
  const second = { ...initial, id: "release-2", failed: false };
  const row = { ...demoPipelines[0], productionDeployments: [initial, second] };
  const duplicate = { ...row, id: "duplicate", productionDeployments: [initial] };
  const measured = buildDashboard([row, duplicate]).metrics.dora;
  assert.equal(measured.deploymentFrequency, 2);
  assert.equal(measured.changeFailures, 1);
  assert.equal(measured.changeFailureRate, 50);
  const partial = buildDashboard([{ ...row, productionDeployments: [initial, { ...second, failed: undefined }] }]).metrics.dora;
  assert.equal(partial.knownOutcomes, 1);
  assert.equal(partial.changeFailureRate, null);
});
