const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

export const demoPipelines = [
  {
    id: "pipe-1842",
    project: "payments-api",
    branch: "main",
    status: "success",
    durationSec: 248,
    startedAt: minutesAgo(18),
    changedFiles: 7,
    failedTests: 0,
    flakyTests: 0,
    vulnerabilities: { critical: 0, high: 1 },
    deploys: 1,
    owner: "Platform",
    commit: "a82f91c",
    failureSignature: null
  },
  {
    id: "pipe-1841",
    project: "checkout-web",
    branch: "feat/express-pay",
    status: "failed",
    durationSec: 731,
    startedAt: minutesAgo(41),
    changedFiles: 31,
    failedTests: 4,
    flakyTests: 2,
    vulnerabilities: { critical: 0, high: 3 },
    deploys: 0,
    owner: "Commerce",
    commit: "c144e0b",
    failureSignature: "browser-contract / checkout-total"
  },
  {
    id: "pipe-1840",
    project: "customer-profile",
    branch: "main",
    status: "running",
    durationSec: 392,
    startedAt: minutesAgo(9),
    changedFiles: 12,
    failedTests: 0,
    flakyTests: 0,
    vulnerabilities: { critical: 0, high: 0 },
    deploys: 0,
    owner: "Identity",
    commit: "f0a98d2",
    failureSignature: null
  },
  {
    id: "pipe-1839",
    project: "order-events",
    branch: "release/2026.11",
    status: "success",
    durationSec: 516,
    startedAt: minutesAgo(67),
    changedFiles: 44,
    failedTests: 0,
    flakyTests: 1,
    vulnerabilities: { critical: 0, high: 0 },
    deploys: 1,
    owner: "Fulfillment",
    commit: "6bc11f4",
    failureSignature: null
  },
  {
    id: "pipe-1838",
    project: "checkout-web",
    branch: "main",
    status: "failed",
    durationSec: 684,
    startedAt: minutesAgo(102),
    changedFiles: 19,
    failedTests: 2,
    flakyTests: 1,
    vulnerabilities: { critical: 1, high: 2 },
    deploys: 0,
    owner: "Commerce",
    commit: "974de13",
    failureSignature: "browser-contract / checkout-total"
  },
  {
    id: "pipe-1837",
    project: "catalog-sync",
    branch: "main",
    status: "canceled",
    durationSec: 103,
    startedAt: minutesAgo(148),
    changedFiles: 3,
    failedTests: 0,
    flakyTests: 0,
    vulnerabilities: { critical: 0, high: 0 },
    deploys: 0,
    owner: "Merchandising",
    commit: "11d5c2e",
    failureSignature: null
  }
];

export function calculateRisk(pipeline) {
  const reasons = [];
  let score = 0;

  if (pipeline.status === "failed") {
    score += 30;
    reasons.push("Pipeline is currently failing");
  }
  if (pipeline.failedTests > 0) {
    score += Math.min(25, pipeline.failedTests * 5);
    reasons.push(`${pipeline.failedTests} failing test${pipeline.failedTests === 1 ? "" : "s"}`);
  }
  if (pipeline.flakyTests > 0) {
    score += Math.min(15, pipeline.flakyTests * 5);
    reasons.push(`${pipeline.flakyTests} flaky test signal${pipeline.flakyTests === 1 ? "" : "s"}`);
  }
  if (pipeline.vulnerabilities.critical > 0) {
    score += pipeline.vulnerabilities.critical * 15;
    reasons.push(`${pipeline.vulnerabilities.critical} critical vulnerability signal`);
  }
  if (pipeline.vulnerabilities.high > 0) {
    score += Math.min(20, pipeline.vulnerabilities.high * 8);
    reasons.push(`${pipeline.vulnerabilities.high} high vulnerability signal${pipeline.vulnerabilities.high === 1 ? "" : "s"}`);
  }
  if (pipeline.durationSec > 600) {
    score += 10;
    reasons.push("Long-running pipeline increases recovery cost");
  }
  if (pipeline.changedFiles > 25) {
    score += 5;
    reasons.push("Large change surface");
  }

  const normalized = Math.min(score, 100);
  const level = normalized >= 70 ? "high" : normalized >= 40 ? "guarded" : "low";
  const recommendation = level === "high"
    ? "Hold promotion and route to the owning team."
    : level === "guarded"
      ? "Require an additional reviewer before promotion."
      : "Safe to continue with normal delivery controls.";

  return { score: normalized, level, reasons, recommendation };
}

export function buildDashboard(pipelines) {
  const completed = pipelines.filter((pipeline) => pipeline.status !== "running");
  const successful = completed.filter((pipeline) => pipeline.status === "success");
  const failed = completed.filter((pipeline) => pipeline.status === "failed");
  const durations = completed.map((pipeline) => pipeline.durationSec);
  const clusters = new Map();

  for (const pipeline of failed) {
    if (!pipeline.failureSignature) continue;
    const cluster = clusters.get(pipeline.failureSignature) ?? { signature: pipeline.failureSignature, count: 0, projects: new Set() };
    cluster.count += 1;
    cluster.projects.add(pipeline.project);
    clusters.set(pipeline.failureSignature, cluster);
  }

  return {
    pipelines: pipelines.map((pipeline) => ({ ...pipeline, risk: calculateRisk(pipeline) })),
    metrics: {
      active: pipelines.filter((pipeline) => pipeline.status === "running").length,
      successRate: completed.length ? Math.round((successful.length / completed.length) * 100) : 0,
      failed: failed.length,
      medianDurationSec: durations.sort((a, b) => a - b)[Math.floor(durations.length / 2)] ?? 0,
      deployments: pipelines.reduce((sum, pipeline) => sum + pipeline.deploys, 0),
      riskAlerts: pipelines.filter((pipeline) => calculateRisk(pipeline).level === "high").length
    },
    failureClusters: [...clusters.values()]
      .map((cluster) => ({ ...cluster, projects: [...cluster.projects] }))
      .sort((a, b) => b.count - a.count),
    generatedAt: new Date().toISOString()
  };
}

export function createSimulatedPipeline(sequence) {
  return {
    id: `pipe-${sequence}`,
    project: "risk-lab",
    branch: "feat/change-impact",
    status: "running",
    durationSec: 8,
    startedAt: new Date().toISOString(),
    changedFiles: 14,
    failedTests: 0,
    flakyTests: 0,
    vulnerabilities: { critical: 0, high: 0 },
    deploys: 0,
    owner: "Developer Experience",
    commit: "simulated",
    failureSignature: null
  };
}
