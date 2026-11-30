import test from "node:test";
import assert from "node:assert/strict";
import { buildDashboard, calculateRisk, demoPipelines } from "../src/domain.js";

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
  assert.equal(dashboard.metrics.deployments, 2);
});
