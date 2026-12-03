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

export function evaluatePolicy(pipeline, policy = {}) {
  const maxRisk = Number(policy.maxRisk ?? 70);
  const blockCritical = policy.blockCritical !== false;
  const reasons = [];
  if (pipeline.risk?.score >= maxRisk) reasons.push(`risk score ${pipeline.risk.score} meets or exceeds ${maxRisk}`);
  if (blockCritical && Number(pipeline.vulnerabilities?.critical ?? 0) > 0) reasons.push("critical vulnerability evidence is present");
  if (Number(pipeline.failedTests ?? 0) > Number(policy.maxFailedTests ?? 0)) reasons.push("failing tests exceed the promotion policy");
  return { allowed: reasons.length === 0, reasons, policy: { maxRisk, blockCritical, maxFailedTests: Number(policy.maxFailedTests ?? 0) } };
}

export function normalizePipelineStatus(value) {
  const status = String(value ?? "unknown").trim().toLowerCase();
  if (["passed", "succeeded"].includes(status)) return "success";
  if (["failure", "error", "timed_out", "startup_failure"].includes(status)) return "failed";
  if (["aborted", "cancelled"].includes(status)) return "canceled";
  return status || "unknown";
}

const activeStatuses = new Set(["running", "pending", "queued", "in_progress", "created", "preparing", "waiting", "scheduled", "waiting_for_resource", "requested"]);
const completedStatuses = new Set(["success", "failed", "canceled", "skipped", "neutral", "unstable"]);
const ratio = (count, total) => total ? Math.round(count * 1000 / total) / 10 : null;

function median(values) {
  const ordered = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  if (!ordered.length) return null;
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

export const pipelineMetricFilters = new Map([
  ["success", (pipeline) => pipeline.status === "success"],
  ["failed", (pipeline) => pipeline.status === "failed"],
  ["running", (pipeline) => activeStatuses.has(pipeline.status)],
  ["risk", (pipeline) => pipeline.risk.level === "high"],
  ["blocked", (pipeline) => !pipeline.policy.allowed],
  ["deployments", (pipeline) => pipeline.deploys > 0 || pipeline.productionDeployments?.length > 0],
  ["change-failed", (pipeline) => pipeline.productionDeployments?.some((deployment) => deployment.failed === true)]
]);

export function buildDashboard(pipelines, policy = {}) {
  const unique = [...new Map(pipelines.map((pipeline) => [pipeline.id, pipeline])).values()];
  const deploymentKeys = new Set();
  const enriched = unique.map((item) => {
    const pipeline = { ...item, status: normalizePipelineStatus(item.status) };
    if (pipeline.productionDeployments) {
      pipeline.productionDeployments = pipeline.productionDeployments.filter((deployment) => {
        const key = JSON.stringify([pipeline.provider, pipeline.projectId ?? pipeline.project, deployment.id]);
        if (deploymentKeys.has(key)) return false;
        deploymentKeys.add(key);
        return true;
      });
    }
    const risk = calculateRisk(pipeline);
    return { ...pipeline, risk, policy: evaluatePolicy({ ...pipeline, risk }, policy) };
  });
  const matching = (metric) => enriched.filter(pipelineMetricFilters.get(metric));
  const completed = enriched.filter((pipeline) => completedStatuses.has(pipeline.status));
  const successful = matching("success");
  const failed = matching("failed");
  const decisive = successful.length + failed.length;
  const statusCounts = Object.create(null);
  for (const { status } of enriched) statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  const clusters = new Map();

  for (const pipeline of failed) {
    if (!pipeline.failureSignature) continue;
    const cluster = clusters.get(pipeline.failureSignature) ?? { signature: pipeline.failureSignature, count: 0, projects: new Set() };
    cluster.count += 1;
    cluster.projects.add(pipeline.project);
    clusters.set(pipeline.failureSignature, cluster);
  }

  const deployments = matching("deployments");
  const production = deployments.flatMap((pipeline) => pipeline.productionDeployments ?? []);
  const knownOutcomes = production.filter((deployment) => typeof deployment.failed === "boolean").length;
  const changeFailures = production.filter((deployment) => deployment.failed === true).length;
  const deploymentTimeline = deployments.flatMap((pipeline) => {
    const run = { id: pipeline.id, provider: pipeline.provider, project: pipeline.project, commit: pipeline.commit, owner: pipeline.owner, webUrl: pipeline.webUrl };
    if (!pipeline.productionDeployments?.length) return [{ ...run, status: "reported", deployedAt: pipeline.startedAt }];
    return pipeline.productionDeployments.map((deployment) => ({ ...run, id: deployment.id, status: deployment.failed === true ? "failed" : deployment.failed === false ? "success" : "unknown", deployedAt: deployment.deployedAt }));
  }).sort((a, b) => Date.parse(b.deployedAt ?? 0) - Date.parse(a.deployedAt ?? 0)).slice(0, 20);
  return {
    pipelines: enriched,
    metrics: {
      total: enriched.length,
      statusCounts,
      completed: completed.length,
      active: matching("running").length,
      decisive,
      successful: successful.length,
      successRate: ratio(successful.length, decisive),
      failed: failed.length,
      pipelineFailureRate: ratio(failed.length, decisive),
      medianDurationSec: median(completed.map((pipeline) => pipeline.durationSec)),
      deployments: enriched.reduce((sum, pipeline) => sum + (Number(pipeline.deploys) || 0), 0),
      deployedPipelines: deployments.length,
      riskAlerts: matching("risk").length,
      policyBlocked: matching("blocked").length,
      dora: {
        deploymentFrequency: production.length,
        leadTimeSec: median(deployments.map((pipeline) => pipeline.leadTimeSec)),
        changeFailures,
        knownOutcomes,
        changeFailureRate: knownOutcomes === production.length ? ratio(changeFailures, production.length) : null,
        recoveryTimeSec: median(matching("change-failed").map((pipeline) => pipeline.recoveryTimeSec))
      }
    },
    deploymentTimeline,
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

export const demoProjects = [
  { id: "project-101", provider: "demo", providerLabel: "Demo", groupId: "group-1", group: "commerce", name: "payments-api", path: "payments-api", namespace: "commerce", topics: ["payments", "production"], defaultBranch: "main", visibility: "private", lastActivityAt: minutesAgo(18) },
  { id: "project-102", provider: "demo", providerLabel: "Demo", groupId: "group-1", group: "commerce", name: "checkout-web", path: "checkout-web", namespace: "commerce", topics: ["web", "browser"], defaultBranch: "main", visibility: "private", lastActivityAt: minutesAgo(41) },
  { id: "project-103", provider: "demo", providerLabel: "Demo", groupId: "group-2", group: "identity", name: "customer-profile", path: "customer-profile", namespace: "identity", topics: ["identity"], defaultBranch: "main", visibility: "internal", lastActivityAt: minutesAgo(9) },
  { id: "project-104", provider: "demo", providerLabel: "Demo", groupId: "group-3", group: "fulfillment", name: "order-events", path: "order-events", namespace: "fulfillment", topics: ["events"], defaultBranch: "main", visibility: "private", lastActivityAt: minutesAgo(67) }
];

export const demoGroups = [
  { id: "group-1", provider: "demo", providerLabel: "Demo", name: "commerce", path: "commerce" },
  { id: "group-2", provider: "demo", providerLabel: "Demo", name: "identity", path: "identity" },
  { id: "group-3", provider: "demo", providerLabel: "Demo", name: "fulfillment", path: "fulfillment" }
];

export const demoSchedules = [
  { id: "schedule-101", projectId: "project-101", project: "payments-api", description: "Nightly integration", ref: "main", cron: "0 2 * * *", active: true, nextRunAt: minutesAgo(-420), lastPipelineStatus: "success", owner: "Platform" },
  { id: "schedule-102", projectId: "project-102", project: "checkout-web", description: "Browser contract", ref: "main", cron: "*/30 * * * *", active: true, nextRunAt: minutesAgo(-22), lastPipelineStatus: "failed", owner: "Commerce" },
  { id: "schedule-103", projectId: "project-103", project: "customer-profile", description: "Weekly dependency audit", ref: "main", cron: "0 5 * * 1", active: false, nextRunAt: null, lastPipelineStatus: "canceled", owner: "Identity" }
];

export const demoBranches = [
  { id: "branch-101-main", projectId: "project-101", project: "payments-api", name: "main", commit: "a82f91c", pipelineStatus: "success", updatedAt: minutesAgo(18) },
  { id: "branch-102-feature", projectId: "project-102", project: "checkout-web", name: "feat/express-pay", commit: "c144e0b", pipelineStatus: "failed", updatedAt: minutesAgo(41) },
  { id: "branch-102-main", projectId: "project-102", project: "checkout-web", name: "main", commit: "974de13", pipelineStatus: "failed", updatedAt: minutesAgo(102) },
  { id: "branch-103-main", projectId: "project-103", project: "customer-profile", name: "main", commit: "f0a98d2", pipelineStatus: "running", updatedAt: minutesAgo(9) },
  { id: "branch-104-release", projectId: "project-104", project: "order-events", name: "release/2026.11", commit: "6bc11f4", pipelineStatus: "success", updatedAt: minutesAgo(67) }
];

export const demoJobs = [
  { id: "job-101", pipelineId: "pipe-1841", projectId: "project-102", project: "checkout-web", name: "browser-contract", stage: "test", status: "failed", durationSec: 312, runner: "linux-x86", artifacts: 1, startedAt: minutesAgo(42) },
  { id: "job-102", pipelineId: "pipe-1841", projectId: "project-102", project: "checkout-web", name: "unit-tests", stage: "test", status: "success", durationSec: 88, runner: "linux-x86", artifacts: 0, startedAt: minutesAgo(43) },
  { id: "job-103", pipelineId: "pipe-1842", projectId: "project-101", project: "payments-api", name: "deploy-production", stage: "deploy", status: "success", durationSec: 74, runner: "kubernetes", artifacts: 0, startedAt: minutesAgo(19) },
  { id: "job-104", pipelineId: "pipe-1840", projectId: "project-103", project: "customer-profile", name: "build", stage: "build", status: "running", durationSec: 392, runner: "linux-arm64", artifacts: 1, startedAt: minutesAgo(9) }
];

export const demoArtifacts = [
  { id: "artifact-101", projectId: "project-102", project: "checkout-web", job: "browser-contract", filename: "playwright-report.zip", sizeBytes: 1840000, expireAt: minutesAgo(-10080), downloadUrl: "#" },
  { id: "artifact-102", projectId: "project-103", project: "customer-profile", job: "build", filename: "customer-profile.tar.gz", sizeBytes: 12400000, expireAt: minutesAgo(-2880), downloadUrl: "#" },
  { id: "artifact-103", projectId: "project-101", project: "payments-api", job: "unit-tests", filename: "coverage.xml", sizeBytes: 284000, expireAt: minutesAgo(-4320), downloadUrl: "#" }
];

export function buildDemoWorkspace(pipelines) {
  const latestPipelines = demoProjects.map((project) => pipelines.filter((pipeline) => pipeline.project === project.name).sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))[0]).filter(Boolean);
  return {
    dashboard: buildDashboard(pipelines),
    groups: demoGroups,
    latestPipelines,
    projects: demoProjects,
    schedules: demoSchedules,
    branches: demoBranches,
    jobs: demoJobs,
    artifacts: demoArtifacts
  };
}
