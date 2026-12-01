import { buildDashboard, calculateRisk } from "./domain.js";

const asArray = (value) => Array.isArray(value) ? value : [];
const safeProvider = (value) => String(value ?? "generic").toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 64) || "generic";
const shortSha = (value) => String(value ?? "").slice(0, 7);

export function normalizeCanonicalEvent(providerName, payload = {}) {
  const provider = safeProvider(providerName);
  const source = payload.pipeline ?? payload;
  const pipelineId = String(source.id ?? source.pipelineId ?? source.runId ?? `${Date.now()}`);
  const projectId = String(source.projectId ?? source.repositoryId ?? source.project ?? source.repository ?? "unknown-project");
  const projectName = String(source.projectName ?? source.repositoryName ?? source.project ?? source.repository ?? projectId);
  const status = String(source.status ?? source.conclusion ?? "unknown").toLowerCase().replace("cancelled", "canceled");
  const pipeline = {
    id: `${provider}-${projectId}-${pipelineId}`,
    provider,
    providerLabel: payload.providerLabel ?? provider,
    projectId,
    pipelineId,
    project: projectName,
    branch: source.branch ?? source.ref ?? "",
    status,
    durationSec: Number(source.durationSec ?? source.duration ?? 0),
    leadTimeSec: Number(source.leadTimeSec ?? source.lead_time_sec ?? source.durationSec ?? 0),
    recoveryTimeSec: Number(source.recoveryTimeSec ?? source.recovery_time_sec ?? 0),
    startedAt: source.startedAt ?? source.started_at ?? source.updatedAt ?? new Date().toISOString(),
    changedFiles: Number(source.changedFiles ?? 0),
    failedTests: Number(source.failedTests ?? 0),
    flakyTests: Number(source.flakyTests ?? 0),
    vulnerabilities: { critical: Number(source.vulnerabilities?.critical ?? 0), high: Number(source.vulnerabilities?.high ?? 0) },
    securityEvidence: source.securityEvidence ?? source.sbom ?? source.vulnerabilityReportUrl,
    deploys: Number(source.deploys ?? 0),
    owner: source.owner ?? provider,
    commit: shortSha(source.commit ?? source.sha),
    failureSignature: source.failureSignature ?? null,
    webUrl: source.webUrl ?? source.url,
    workflow: source.workflow ?? source.name,
    risk: calculateRisk({ status, failedTests: Number(source.failedTests ?? 0), flakyTests: Number(source.flakyTests ?? 0), vulnerabilities: { critical: Number(source.vulnerabilities?.critical ?? 0), high: Number(source.vulnerabilities?.high ?? 0) }, durationSec: Number(source.durationSec ?? source.duration ?? 0), changedFiles: Number(source.changedFiles ?? 0) })
  };
  const project = { id: `${provider}-${projectId}`, provider, providerLabel: payload.providerLabel ?? provider, providerProjectId: projectId, name: projectName, path: source.projectPath ?? projectName, namespace: source.namespace ?? provider, group: source.group ?? source.namespace ?? provider, topics: source.topics ?? [], defaultBranch: source.defaultBranch ?? "main", visibility: source.visibility ?? "unknown", owner: source.owner ?? provider, lastActivityAt: pipeline.startedAt, webUrl: source.projectUrl ?? source.webUrl ?? source.url };
  const jobs = asArray(payload.jobs).map((job, index) => ({ id: `${pipeline.id}-job-${job.id ?? index}`, provider, providerLabel: payload.providerLabel ?? provider, jobId: job.id ?? index, projectId, project: projectName, name: job.name ?? `job-${index + 1}`, stage: job.stage ?? "pipeline", status: job.status ?? "unknown", durationSec: Number(job.durationSec ?? job.duration ?? 0), runner: job.runner ?? "external runner", artifacts: asArray(job.artifacts).length, startedAt: job.startedAt ?? pipeline.startedAt, webUrl: job.webUrl }));
  const artifacts = asArray(payload.artifacts).map((artifact, index) => ({ id: `${pipeline.id}-artifact-${artifact.id ?? index}`, provider, providerLabel: payload.providerLabel ?? provider, artifactId: artifact.id ?? index, projectId, project: projectName, job: artifact.job ?? "pipeline", jobId: artifact.jobId ?? pipelineId, filename: artifact.filename ?? artifact.name ?? `artifact-${index + 1}`, sizeBytes: Number(artifact.sizeBytes ?? artifact.size ?? 0), expireAt: artifact.expireAt ?? artifact.expiresAt, downloadUrl: artifact.downloadUrl ?? "#" }));
  const branches = source.branch ? [{ id: `${provider}-${projectId}-branch-${source.branch}`, provider, providerLabel: payload.providerLabel ?? provider, projectId, project: projectName, name: source.branch, commit: shortSha(source.commit ?? source.sha), pipelineStatus: status, updatedAt: pipeline.startedAt, webUrl: source.branchUrl }] : [];
  return { dashboard: buildDashboard([pipeline]), projects: [project], schedules: asArray(payload.schedules), branches, jobs, artifacts };
}

export function validateCanonicalEvent(payload) {
  const source = payload?.pipeline ?? payload;
  if (!source || (!source.id && !source.pipelineId && !source.runId)) return "pipeline id is required";
  if (!source.project && !source.projectId && !source.repository && !source.repositoryId) return "project or repository is required";
  return null;
}
