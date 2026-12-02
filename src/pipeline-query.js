import { pipelineMetricFilters } from "./domain.js";

const sortKeys = new Set(["provider", "project", "group", "branch", "source", "status", "risk", "durationSec", "startedAt", "updatedAt"]);
const includes = (value, query) => String(value ?? "").toLowerCase().includes(query);
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const sortValue = (row, key) => {
  if (key === "risk") return row.risk.score;
  if (key === "startedAt" || key === "updatedAt") return Date.parse(row[key] ?? row.startedAt) || 0;
  return row[key] ?? "";
};

export function queryPipelines(pipelines, params) {
  const value = (key) => (params.get(key) ?? "").trim().toLowerCase();
  const query = value("search");
  const status = value("status");
  const group = value("group");
  const branch = value("branch");
  const trigger = value("trigger");
  const topic = value("topic");
  const failedJob = value("failedJob");
  const metric = params.get("metric");
  const metricMatches = pipelineMetricFilters.get(metric);
  if (metric && !metricMatches) return null;
  const sort = params.get("sort");
  const key = sortKeys.has(sort) ? sort : "updatedAt";
  const direction = params.get("direction") === "asc" ? 1 : -1;

  return pipelines.filter((row) =>
    (!metricMatches || metricMatches(row)) &&
    (!status || status === "all" || row.status === status) &&
    (!group || includes(row.group ?? row.namespace, group)) &&
    (!branch || includes(row.branch, branch)) &&
    (!trigger || includes(row.source, trigger)) &&
    (!topic || (row.topics ?? []).some((item) => includes(item, topic))) &&
    (!failedJob || (row.failedJobs ?? []).some((job) => includes(`${job.name} ${job.status}`, failedJob))) &&
    (!query || [row.id, row.provider, row.providerLabel, row.project, row.pipelineId, row.group, row.branch, row.status, row.source, row.commit, row.owner, row.workflow].some((item) => includes(item, query)))
  ).sort((left, right) => {
    const a = sortValue(left, key);
    const b = sortValue(right, key);
    const order = typeof a === "number" && typeof b === "number" ? a - b : collator.compare(a, b);
    return direction * order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  });
}
