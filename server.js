import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDemoWorkspace, buildDashboard, createSimulatedPipeline, demoPipelines } from "./src/domain.js";
import { GitLabClient } from "./src/gitlab.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicRoot = path.join(root, "public");
const port = Number(process.env.PORT ?? 8080);
const version = "0.2.1";
const gitlabBaseUrl = process.env.GITLAB_BASE_URL ?? "https://gitlab.com";
const remoteEnabled = Boolean(process.env.GITLAB_TOKEN && process.env.GITLAB_GROUP_ID);
const gitlabCacheTtlSeconds = Number(process.env.GITLAB_CACHE_TTL_SECONDS ?? 60);
const gitlabHistoryDays = Number(process.env.GITLAB_PIPELINE_HISTORY_DAYS ?? 30);
const gitlab = remoteEnabled ? new GitLabClient({ baseUrl: gitlabBaseUrl, token: process.env.GITLAB_TOKEN, groupId: process.env.GITLAB_GROUP_ID, historyDays: gitlabHistoryDays }) : null;
let workspaceCache = null;
let pipelines = [...demoPipelines];
let sequence = 1900;

const contentTypes = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

function writeJson(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(payload));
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

async function getWorkspace() {
  if (gitlab) {
    if (workspaceCache && workspaceCache.expiresAt > Date.now()) return workspaceCache.value;
    const value = await gitlab.loadWorkspace();
    workspaceCache = { value, expiresAt: Date.now() + Math.max(5, gitlabCacheTtlSeconds) * 1000 };
    return value;
  }
  return buildDemoWorkspace(pipelines);
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(publicRoot, `.${requested}`);
  if (!filePath.startsWith(publicRoot)) return writeJson(response, 403, { error: "Forbidden" });
  try {
    const content = await fs.readFile(filePath);
    response.writeHead(200, { "content-type": contentTypes[path.extname(filePath)] ?? "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
    response.end(content);
  } catch {
    writeJson(response, 404, { error: "Not found" });
  }
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") return writeJson(response, 200, { status: "ok", service: "gitlab-lens", version, mode: remoteEnabled ? "gitlab" : "demo" });
  if (request.method === "GET" && url.pathname === "/api/config") {
    return writeJson(response, 200, { mode: remoteEnabled ? "gitlab" : "demo", baseUrl: gitlabBaseUrl, groupConfigured: Boolean(process.env.GITLAB_GROUP_ID), cacheTtlSeconds: gitlabCacheTtlSeconds, pipelineHistoryDays: gitlabHistoryDays, features: ["pipelines", "schedules", "projects", "branches", "jobs", "artifacts", "sorting", "filtering", "pipeline-actions", "artifact-downloads"] });
  }
  if (request.method === "GET" && url.pathname.match(/^\/api\/artifacts\/[^/]+\/download$/)) {
    if (!gitlab) return writeJson(response, 409, { error: "Artifact downloads require GitLab configuration" });
    const projectId = url.searchParams.get("projectId");
    const jobId = url.searchParams.get("jobId");
    if (!projectId || !jobId) return writeJson(response, 400, { error: "projectId and jobId are required" });
    try {
      const artifact = await gitlab.downloadArtifact(projectId, jobId);
      response.writeHead(200, { "content-type": artifact.contentType, "content-disposition": "attachment; filename=gitlab-artifact.zip", "cache-control": "no-store" });
      return response.end(artifact.bytes);
    } catch (error) {
      return writeJson(response, 502, { error: error.message });
    }
  }
  if (request.method === "GET" && ["/api/workspace", "/api/dashboard", "/api/projects", "/api/schedules", "/api/branches", "/api/jobs", "/api/artifacts"].includes(url.pathname)) {
    try {
      const workspace = await getWorkspace();
      if (url.pathname === "/api/workspace") return writeJson(response, 200, workspace);
      if (url.pathname === "/api/dashboard") return writeJson(response, 200, workspace.dashboard);
      return writeJson(response, 200, workspace[url.pathname.slice("/api/".length)]);
    } catch (error) {
      return writeJson(response, 502, { error: "Unable to read GitLab workspace", detail: error.message });
    }
  }
  if (request.method === "POST" && url.pathname === "/api/simulate") {
    if (remoteEnabled) return writeJson(response, 409, { error: "Simulation is available only in demo mode" });
    const pipeline = createSimulatedPipeline(sequence++);
    pipelines = [pipeline, ...pipelines];
    return writeJson(response, 201, { pipeline, dashboard: buildDashboard(pipelines) });
  }
  const pipelineAction = url.pathname.match(/^\/api\/pipelines\/([^/]+)\/(retry|cancel)$/);
  if (request.method === "POST" && pipelineAction) {
    const body = await readBody(request);
    if (!gitlab) return writeJson(response, 409, { error: "Pipeline actions require GitLab configuration" });
    try {
      const result = await gitlab.pipelineAction(body.projectId, body.pipelineId ?? pipelineAction[1], pipelineAction[2]);
      workspaceCache = null;
      return writeJson(response, 200, { status: "ok", result });
    } catch (error) {
      return writeJson(response, 502, { error: error.message });
    }
  }
  const scheduleAction = url.pathname.match(/^\/api\/schedules\/([^/]+)\/(play|take-ownership)$/);
  if (request.method === "POST" && scheduleAction) {
    const body = await readBody(request);
    if (!gitlab) return writeJson(response, 409, { error: "Schedule actions require GitLab configuration" });
    try {
      const action = scheduleAction[2] === "take-ownership" ? "takeOwnership" : scheduleAction[2];
      const result = await gitlab.scheduleAction(body.projectId, body.scheduleId ?? scheduleAction[1], action);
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
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "no-referrer");
  try {
    if (url.pathname.startsWith("/api/")) {
      const handled = await handleApi(request, response, url);
      if (handled !== null) return handled;
    }
    if (request.method === "GET") return serveStatic(response, url.pathname);
    return writeJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    return writeJson(response, 400, { error: error.message });
  }
});

server.listen(port, "0.0.0.0", () => console.log(`GitLab Lens listening on http://0.0.0.0:${port}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
