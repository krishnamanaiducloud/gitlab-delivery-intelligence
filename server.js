import http from "node:http";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import packageJson from "./package.json" with { type: "json" };
import { buildDemoWorkspace, buildDashboard, createSimulatedPipeline, demoPipelines } from "./src/domain.js";
import { createConfiguredProviders, mergeWorkspaces } from "./src/providers.js";
import { normalizeCanonicalEvent, validateCanonicalEvent } from "./src/ingest.js";
import { queryPipelines } from "./src/pipeline-query.js";
import { AuthManager } from "./src/auth.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicRoot = path.join(root, "public");
const port = Number(process.env.PORT ?? 8080);
const basePath = String(process.env.BASE_PATH ?? "").trim().replace(/^\/+|\/+$/g, "");
const routeBasePath = basePath ? `/${basePath}` : "";
const version = process.env.APP_VERSION ?? packageJson.version;
const providers = createConfiguredProviders();
const providerMap = new Map(providers.map((provider) => [provider.provider, provider]));
const remoteEnabled = providers.length > 0;
const cacheTtlSeconds = Number(process.env.DELIVERY_CACHE_TTL_SECONDS ?? process.env.GITLAB_CACHE_TTL_SECONDS ?? 60);
const apiReadOnly = String(process.env.API_READ_ONLY ?? "true") !== "false";
const hideWriteActions = String(process.env.UI_HIDE_WRITE_ACTIONS ?? "false") === "true";
const promotionPolicy = (() => { try { return JSON.parse(process.env.DELIVERY_POLICY_JSON ?? "{}"); } catch { return {}; } })();
const ownershipMap = (() => { try { return JSON.parse(process.env.DELIVERY_OWNERSHIP_JSON ?? "{}"); } catch { return {}; } })();
let workspaceCache = null;
let workspaceRefresh = null;
let pipelines = [...demoPipelines];
let sequence = 1900;
let ingestedWorkspaces = [];
const ingestionKeys = new Map();
const pipelineSnapshots = new Map();
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const auth = new AuthManager({ routeBasePath, log });

const contentTypes = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

function writeJson(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(payload));
}

function writeText(response, status, text) {
  response.writeHead(status, { "content-type": "text/plain; version=0.0.4; charset=utf-8", "cache-control": "no-store" });
  response.end(text);
}

function log(level, event, fields = {}) {
  const entry = { timestamp: new Date().toISOString(), level, event, ...fields };
  const write = level === "error" ? console.error : level === "warn" ? console.warn : console.info;
  write(JSON.stringify(entry));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error("Request body too large"));
    });
    request.on("end", () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch { reject(new Error("Invalid JSON body")); }
    });
    request.on("error", reject);
  });
}

function pageOf(items, url, defaultLimit = 100) {
  const positiveInteger = (key, fallback) => {
    const value = Number(url.searchParams.get(key));
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
  };
  const limit = Math.min(100, positiveInteger("limit", defaultLimit));
  const page = positiveInteger("page", 1);
  const start = (page - 1) * limit;
  return { items: items.slice(start, start + limit), total: items.length, page, limit, hasNext: start + limit < items.length };
}

function rememberPipelineSnapshot(workspace) {
  const rows = workspace.dashboard.pipelines;
  const id = workspace.pipelineSnapshot;
  pipelineSnapshots.delete(id);
  pipelineSnapshots.set(id, rows);
  if (pipelineSnapshots.size > 3) pipelineSnapshots.delete(pipelineSnapshots.keys().next().value);
}

function pipelinePage(rows, url, snapshot) {
  const matches = queryPipelines(rows, url.searchParams);
  return matches && { ...pageOf(matches, url), snapshot };
}

function applyGovernance(workspace) {
  workspace.dashboard = buildDashboard(workspace.dashboard.pipelines, promotionPolicy);
  const ownerFor = (item) => ownershipMap[item.project] ?? ownershipMap[item.path] ?? ownershipMap[item.name] ?? item.owner;
  workspace.projects = (workspace.projects ?? []).map((project) => ({ ...project, owner: ownerFor(project) }));
  workspace.dashboard.pipelines = workspace.dashboard.pipelines.map((pipeline) => ({ ...pipeline, owner: ownerFor(pipeline) }));
  workspace.pipelineSnapshot = digest([...workspace.dashboard.pipelines].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  rememberPipelineSnapshot(workspace);
  return workspace;
}

function deliverySummary(workspace) {
  const allPipelines = workspace.dashboard?.pipelines ?? [];
  const riskAlerts = allPipelines
    .filter((pipeline) => pipeline.risk?.level === "high")
    .sort((left, right) => Number(right.risk?.score ?? 0) - Number(left.risk?.score ?? 0))
    .slice(0, 12);
  const policyBlocks = allPipelines
    .filter((pipeline) => pipeline.policy?.allowed === false)
    .sort((left, right) => Number(right.risk?.score ?? 0) - Number(left.risk?.score ?? 0))
    .slice(0, 12);
  const controls = [
    { key: "critical-cve", label: "Critical CVE gate", detail: "Stops promotion when critical evidence is present", enabled: promotionPolicy.blockCritical !== false, count: allPipelines.filter((pipeline) => Number(pipeline.vulnerabilities?.critical ?? 0) > 0).length },
    { key: "risk-review", label: "Change-risk review", detail: `Requires review at risk score ${Number(promotionPolicy.maxRisk ?? 70)} or higher`, enabled: true, count: allPipelines.filter((pipeline) => Number(pipeline.risk?.score ?? 0) >= Number(promotionPolicy.maxRisk ?? 70)).length },
    { key: "failed-tests", label: "Failed-test gate", detail: `Blocks more than ${Number(promotionPolicy.maxFailedTests ?? 0)} failing tests`, enabled: Number(promotionPolicy.maxFailedTests ?? 0) >= 0, count: allPipelines.filter((pipeline) => Number(pipeline.failedTests ?? 0) > Number(promotionPolicy.maxFailedTests ?? 0)).length },
    { key: "flaky-signal", label: "Flaky-test signal", detail: "Highlights repeat offenders for review", enabled: true, count: allPipelines.filter((pipeline) => Number(pipeline.flakyTests ?? 0) > 0).length }
  ];
  return { riskAlerts, policyBlocks, controls, policy: { maxRisk: Number(promotionPolicy.maxRisk ?? 70), blockCritical: promotionPolicy.blockCritical !== false, maxFailedTests: Number(promotionPolicy.maxFailedTests ?? 0) } };
}

function startWorkspaceRefresh() {
  if (workspaceRefresh) return workspaceRefresh;
  const refresh = (async () => {
        log("info", "workspace_refresh_start", { providers: providers.map((provider) => provider.provider), cacheTtlSeconds });
        const results = await Promise.allSettled(providers.map((provider) => provider.loadWorkspace()));
        const workspaces = results.filter((result) => result.status === "fulfilled").map((result) => result.value);
        if (!workspaces.length && !ingestedWorkspaces.length) throw new Error(results.map((result) => result.reason?.message ?? "provider failed").join("; "));
        const value = applyGovernance(mergeWorkspaces([...workspaces, ...ingestedWorkspaces], providers, ingestedWorkspaces.map((workspace) => workspace.dashboard?.pipelines?.[0]?.provider).filter(Boolean)));
        value.providerErrors = [
          ...value.providerErrors,
          ...results.map((result, index) => result.status === "rejected" ? { provider: providers[index].provider, classification: result.reason?.classification ?? "provider_error", status: result.reason?.status ?? null, error: result.reason?.message ?? "provider failed" } : null).filter(Boolean)
        ];
        workspaceCache = { value, expiresAt: Date.now() + Math.max(5, cacheTtlSeconds) * 1000 };
        log("info", "workspace_refresh_complete", { pipelines: value.dashboard.pipelines.length, projects: value.projects.length, providerErrors: value.providerErrors.length });
        return value;
  })();
  workspaceRefresh = refresh.finally(() => { workspaceRefresh = null; });
  return workspaceRefresh;
}

async function getWorkspace() {
  if (remoteEnabled || ingestedWorkspaces.length) {
    if (workspaceCache && workspaceCache.expiresAt > Date.now()) return workspaceCache.value;
    if (workspaceCache) {
      startWorkspaceRefresh().catch((error) => log("error", "workspace_background_refresh_failed", { message: error.message }));
      return workspaceCache.value;
    }
    return startWorkspaceRefresh();
  }
  return applyGovernance(buildDemoWorkspace(pipelines));
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(publicRoot, `.${requested}`);
  if (!filePath.startsWith(publicRoot)) return writeJson(response, 403, { error: "Forbidden" });
  try {
    let content = await fs.readFile(filePath);
    if (path.extname(filePath) === ".html") content = Buffer.from(content.toString().replaceAll("__BASE_PATH__", routeBasePath));
    response.writeHead(200, { "content-type": contentTypes[path.extname(filePath)] ?? "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
    response.end(content);
  } catch {
    writeJson(response, 404, { error: "Not found" });
  }
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && (url.pathname === "/api/health" || url.pathname === "/health")) return writeJson(response, 200, { status: "ok", service: "pipeline-atlas", version, mode: remoteEnabled || ingestedWorkspaces.length ? "providers" : "demo", providers: [...new Set([...providers.map((provider) => provider.provider), ...ingestedWorkspaces.map((workspace) => workspace.dashboard?.pipelines?.[0]?.provider).filter(Boolean)])], auth: auth.describe() });
  if (request.method === "GET" && url.pathname === "/api/config") {
    return writeJson(response, 200, { version, mode: remoteEnabled || ingestedWorkspaces.length ? "providers" : "demo", basePath: routeBasePath || "/", providers: [...new Set([...providers.map((provider) => provider.provider), ...ingestedWorkspaces.map((workspace) => workspace.dashboard?.pipelines?.[0]?.provider).filter(Boolean)])], cacheTtlSeconds, pipelineHistoryDays: Number(process.env.PIPELINE_HISTORY_DAYS ?? process.env.GITLAB_PIPELINE_HISTORY_DAYS ?? 5), readOnly: apiReadOnly, hideWriteActions: hideWriteActions || apiReadOnly, auth: auth.describe(), capabilities: { canSimulate: !remoteEnabled, canStartPipeline: !apiReadOnly, canMutatePipelines: !apiReadOnly, canMutateSchedules: !apiReadOnly }, policy: { maxRisk: Number(promotionPolicy.maxRisk ?? 70), blockCritical: promotionPolicy.blockCritical !== false, maxFailedTests: Number(promotionPolicy.maxFailedTests ?? 0) }, features: ["groups", "latest-pipelines", "pipelines", "schedules", "projects", "branches", "jobs", "artifacts", "sorting", "filtering", "topic-filters", "failed-job-filters", "csv-export", "favorites", "pinned-pipelines", "pipeline-actions", "schedule-actions", "start-pipeline", "artifact-downloads", "prometheus-metrics", "dora-metrics", "deployment-timeline", "security-evidence", "policy-gates", "multi-provider-aggregation", "universal-canonical-ingestion", "sso", "oidc", "openshift-oauth", "encrypted-http-only-session"] });
  }
  if (request.method === "GET" && url.pathname === "/metrics/prometheus") {
    const workspace = await getWorkspace();
    const metrics = workspace.dashboard.metrics;
    return writeText(response, 200, [
      "# HELP pipeline_atlas_pipelines_total Number of pipelines in the current workspace.",
      "# TYPE pipeline_atlas_pipelines_total gauge",
      `pipeline_atlas_pipelines_total ${workspace.dashboard.pipelines.length}`,
      "# HELP pipeline_atlas_pipelines_active Number of active pipelines.",
      "# TYPE pipeline_atlas_pipelines_active gauge",
      `pipeline_atlas_pipelines_active ${metrics.active}`,
      "# HELP pipeline_atlas_pipeline_success_rate_percent Completed pipeline success rate.",
      "# TYPE pipeline_atlas_pipeline_success_rate_percent gauge",
      `pipeline_atlas_pipeline_success_rate_percent ${metrics.successRate ?? "NaN"}`,
      "# HELP pipeline_atlas_risk_alerts Number of high-risk pipelines.",
      "# TYPE pipeline_atlas_risk_alerts gauge",
      `pipeline_atlas_risk_alerts ${metrics.riskAlerts}`,
      ""
    ].join("\n"));
  }
  const ingestMatch = url.pathname.match(/^\/api\/(?:ingest|webhooks)\/([^/]+)$/);
  if (request.method === "POST" && ingestMatch) {
    const configuredSecret = process.env.DELIVERY_INGEST_SECRET;
    const suppliedSecret = request.headers["x-delivery-secret"] ?? String(request.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (configuredSecret && suppliedSecret !== configuredSecret) return writeJson(response, 401, { error: "Invalid ingestion secret" });
    const body = await readBody(request);
    const validationError = validateCanonicalEvent(body);
    if (validationError) return writeJson(response, 400, { error: validationError });
    const workspace = normalizeCanonicalEvent(ingestMatch[1], body);
    const pipelineKey = workspace.dashboard.pipelines[0].id;
    const idempotencyKey = String(request.headers["idempotency-key"] ?? body.eventId ?? body.idempotencyKey ?? digest(body));
    const now = Date.now();
    for (const [key, timestamp] of ingestionKeys) if (now - timestamp > 86_400_000) ingestionKeys.delete(key);
    if (ingestionKeys.has(`${ingestMatch[1]}:${idempotencyKey}`)) return writeJson(response, 200, { accepted: false, duplicate: true, provider: workspace.dashboard.pipelines[0].provider, pipelineId: pipelineKey });
    ingestionKeys.set(`${ingestMatch[1]}:${idempotencyKey}`, now);
    const current = ingestedWorkspaces.find((item) => item.dashboard.pipelines[0].id === pipelineKey)?.dashboard.pipelines[0];
    if (Date.parse(current?.updatedAt) > Date.parse(workspace.dashboard.pipelines[0].updatedAt)) {
      return writeJson(response, 200, { accepted: false, stale: true, provider: current.provider, pipelineId: pipelineKey });
    }
    ingestedWorkspaces = [workspace, ...ingestedWorkspaces.filter((item) => item.dashboard?.pipelines?.[0]?.id !== pipelineKey)].slice(0, 500);
    workspaceCache = null;
    return writeJson(response, 202, { accepted: true, duplicate: false, provider: workspace.dashboard.pipelines[0].provider, pipelineId: pipelineKey });
  }
  if (request.method === "GET" && url.pathname.match(/^\/api\/artifacts\/[^/]+\/download$/)) {
    const provider = providerMap.get(url.searchParams.get("provider") ?? "gitlab");
    if (!provider || typeof provider.downloadArtifact !== "function") return writeJson(response, 409, { error: "This provider does not support artifact downloads" });
    const item = { provider: provider.provider, projectId: url.searchParams.get("projectId"), jobId: url.searchParams.get("jobId"), artifactId: url.searchParams.get("artifactId"), buildNumber: url.searchParams.get("buildNumber"), artifactPath: url.searchParams.get("artifactPath") };
    if (!item.projectId || (!item.jobId && !item.artifactId)) return writeJson(response, 400, { error: "projectId and artifact identifier are required" });
    try {
      const artifact = await provider.downloadArtifact(item);
      response.writeHead(200, { "content-type": artifact.contentType, "content-disposition": "attachment; filename=gitlab-artifact.zip", "cache-control": "no-store" });
      return response.end(artifact.bytes);
    } catch (error) {
      return writeJson(response, 502, { error: error.message });
    }
  }
  if (request.method === "GET" && ["/api/workspace", "/api/dashboard", "/api/summary", "/api/providers/status", "/api/failure-clusters", "/api/groups", "/api/latest-pipelines", "/api/pipelines", "/api/projects", "/api/schedules", "/api/branches", "/api/jobs", "/api/artifacts"].includes(url.pathname)) {
    try {
      const pagedPipelines = url.pathname === "/api/pipelines" && ["snapshot", "page", "limit", "metric", "search", "sort", "status", "group", "branch", "trigger", "topic", "failedJob"].some((key) => url.searchParams.has(key));
      const requestedSnapshot = pagedPipelines ? url.searchParams.get("snapshot") : null;
      const retained = requestedSnapshot && pipelineSnapshots.get(requestedSnapshot);
      if (retained) {
        const page = pipelinePage(retained, url, requestedSnapshot);
        return page ? writeJson(response, 200, page) : writeJson(response, 400, { error: "Unknown pipeline metric filter" });
      }
      const workspace = await getWorkspace();
      if (url.pathname === "/api/workspace") return writeJson(response, 200, workspace);
      if (url.pathname === "/api/dashboard") return writeJson(response, 200, workspace.dashboard);
      if (url.pathname === "/api/summary") {
        const pipelineSnapshot = workspace.pipelineSnapshot;
        const firstPage = url.searchParams.has("includePipelines") ? pipelinePage(workspace.dashboard.pipelines, url, pipelineSnapshot) : undefined;
        if (firstPage === null) return writeJson(response, 400, { error: "Unknown pipeline metric filter" });
        return writeJson(response, 200, { metrics: workspace.dashboard.metrics, deploymentTimeline: workspace.dashboard.deploymentTimeline, failureClusters: workspace.dashboard.failureClusters, generatedAt: workspace.dashboard.generatedAt, providerErrors: workspace.providerErrors ?? [], pipelineSnapshot, firstPage, ...deliverySummary(workspace) });
      }
      if (pagedPipelines) {
        if (requestedSnapshot && requestedSnapshot !== workspace.pipelineSnapshot) return writeJson(response, 409, { error: "Pipeline data changed. Use Refresh to start from the latest snapshot." });
        const page = pipelinePage(workspace.dashboard.pipelines, url, workspace.pipelineSnapshot);
        return page ? writeJson(response, 200, page) : writeJson(response, 400, { error: "Unknown pipeline metric filter" });
      }
      if (url.pathname === "/api/providers/status") return writeJson(response, 200, { providers: workspace.providers ?? [], providerErrors: workspace.providerErrors ?? [], projects: workspace.projects.length, pipelines: workspace.dashboard.pipelines.length, generatedAt: workspace.dashboard.generatedAt });
      if (url.pathname === "/api/failure-clusters") return writeJson(response, 200, workspace.dashboard.failureClusters);
      const key = url.pathname.slice("/api/".length);
      let values = key === "pipelines" ? workspace.dashboard.pipelines : workspace[key];
      if (key === "jobs" && url.searchParams.has("pipelineId")) {
        const pipelineId = String(url.searchParams.get("pipelineId"));
        const projectId = url.searchParams.get("projectId");
        values = (values ?? []).filter((job) => {
          const jobPipelineId = job.pipelineId ?? job.pipeline_id ?? job.runId ?? job.run_id ?? job.buildNumber;
          return jobPipelineId !== undefined && String(jobPipelineId) === pipelineId && (!projectId || String(job.projectId ?? "") === String(projectId));
        });
      }
      return writeJson(response, 200, url.searchParams.has("page") || url.searchParams.has("limit") ? pageOf(values ?? [], url) : (values ?? []));
    } catch (error) {
      log("error", "workspace_request_failed", { path: url.pathname, classification: error.classification ?? "workspace_error", status: error.status ?? null, message: error.message });
      return writeJson(response, 502, { error: "Unable to read provider workspace", detail: error.message, classification: error.classification ?? "workspace_error", status: error.status ?? null });
    }
  }
  if (request.method === "POST" && url.pathname === "/api/simulate") {
    if (remoteEnabled) return writeJson(response, 409, { error: "Simulation is available only in demo mode" });
    const pipeline = createSimulatedPipeline(sequence++);
    pipelines = [pipeline, ...pipelines];
    return writeJson(response, 201, { pipeline, dashboard: buildDashboard(pipelines) });
  }
  if (request.method === "POST" && url.pathname === "/api/pipelines/start") {
    if (apiReadOnly) return writeJson(response, 409, { error: "Pipeline creation is disabled in read-only mode" });
    const body = await readBody(request);
    const provider = providerMap.get(body.provider ?? "gitlab");
    if (!provider || typeof provider.startPipelineAction !== "function") return writeJson(response, 409, { error: "Starting pipelines requires a configured provider with write support" });
    try {
      const result = await provider.startPipelineAction(body);
      workspaceCache = null;
      return writeJson(response, 201, { status: "ok", result });
    } catch (error) {
      return writeJson(response, 502, { error: error.message });
    }
  }
  const pipelineAction = url.pathname.match(/^\/api\/pipelines\/([^/]+)\/(retry|cancel)$/);
  if (request.method === "POST" && pipelineAction) {
    if (apiReadOnly) return writeJson(response, 409, { error: "Pipeline actions are disabled in read-only mode" });
    const body = await readBody(request);
    const provider = providerMap.get(body.provider ?? "gitlab");
    if (!provider || typeof provider.pipelineAction !== "function") return writeJson(response, 409, { error: "Pipeline actions require a configured provider" });
    try {
      const result = await provider.pipelineAction({ ...body, pipelineId: body.pipelineId ?? pipelineAction[1] }, pipelineAction[2]);
      workspaceCache = null;
      return writeJson(response, 200, { status: "ok", result });
    } catch (error) {
      return writeJson(response, 502, { error: error.message });
    }
  }
  const scheduleAction = url.pathname.match(/^\/api\/schedules\/([^/]+)\/(play|take-ownership)$/);
  if (request.method === "POST" && scheduleAction) {
    if (apiReadOnly) return writeJson(response, 409, { error: "Schedule actions are disabled in read-only mode" });
    const body = await readBody(request);
    const provider = providerMap.get(body.provider ?? "gitlab");
    if (!provider || typeof provider.scheduleAction !== "function") return writeJson(response, 409, { error: "Schedule actions require a configured provider" });
    try {
      const action = scheduleAction[2] === "take-ownership" ? "takeOwnership" : scheduleAction[2];
      const result = await provider.scheduleAction({ ...body, scheduleId: body.scheduleId ?? scheduleAction[1] }, action);
      workspaceCache = null;
      return writeJson(response, 200, { status: "ok", result });
    } catch (error) {
      return writeJson(response, 502, { error: error.message });
    }
  }
  return null;
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const routePath = routeBasePath && (url.pathname === routeBasePath || url.pathname.startsWith(`${routeBasePath}/`)) ? (url.pathname.slice(routeBasePath.length) || "/") : url.pathname;
  const routeUrl = new URL(url);
  routeUrl.pathname = routePath;
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "no-referrer");
  try {
    const authHandled = await auth.handle(request, response, routeUrl);
    if (authHandled !== false) return authHandled;
    const principal = await auth.resolve(request, response);
    request.auth = principal;
    if (auth.required && !principal && !auth.isPublicPath(routePath)) return auth.requireLogin(request, response, routePath);
    if (routePath.startsWith("/api/") || routePath === "/metrics/prometheus" || routePath === "/health") {
      const handled = await handleApi(request, response, routeUrl);
      if (handled !== null) return handled;
    }
    if (request.method === "GET") return serveStatic(response, routePath);
    return writeJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    return writeJson(response, 400, { error: error.message });
  }
});

server.listen(port, "0.0.0.0", () => log("info", "server_started", { port: server.address().port, version, mode: remoteEnabled ? "providers" : "demo", providers: providers.map((provider) => provider.provider), basePath: routeBasePath || "/" }));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
