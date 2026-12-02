import { buildDashboard, calculateRisk } from "./domain.js";

const asArray = (value) => Array.isArray(value) ? value : [];
const shortSha = (value) => String(value ?? "").slice(0, 7);
const projectRef = (project) => project.path_with_namespace ?? project.path ?? project.name;

export class GitLabRequestError extends Error {
  constructor(message, { status = null, contentType = "", endpoint = "", classification = "provider_error", requestId = "" } = {}) {
    super(message);
    this.name = "GitLabRequestError";
    this.status = status;
    this.contentType = contentType;
    this.endpoint = endpoint;
    this.classification = classification;
    this.requestId = requestId;
  }
}

function endpointCategory(path) {
  if (path.includes("/groups")) return "groups";
  if (path.includes("/projects") && path.includes("/pipelines")) return "pipelines";
  if (path.includes("/projects")) return "projects";
  return "provider";
}

function log(level, event, fields = {}) {
  const entry = { timestamp: new Date().toISOString(), level, event, ...fields };
  const write = level === "error" ? console.error : level === "warn" ? console.warn : console.info;
  write(JSON.stringify(entry));
}

function normalizeBaseUrl(value) {
  const raw = String(value ?? "https://gitlab.com").trim().replace(/\/+$/, "");
  return raw.replace(/\/api\/v4$/i, "");
}

export class GitLabClient {
  constructor({ baseUrl, token, groupId, groupIds = [], historyDays = 30, includeSubgroups = true, onlyTopLevel = true, onlyGroupIds = [], skipGroupIds = [], skipProjectIds = [], maxProjects = 200, maxPipelinesPerProject = 500, maxSchedulesPerProject = 100, maxBranchesPerProject = 500, maxJobsPerProject = 500, maxPages = 20, concurrency = 4, requestTimeoutMs = 30000 }) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.token = token;
    this.groupId = groupId;
    this.groupIds = [...new Set([...(groupIds.length ? groupIds : [groupId]).filter(Boolean).map(String)])];
    this.historyDays = historyDays;
    this.includeSubgroups = includeSubgroups;
    this.onlyTopLevel = onlyTopLevel;
    this.onlyGroupIds = new Set(onlyGroupIds.map(String));
    this.skipGroupIds = new Set(skipGroupIds.map(String));
    this.skipProjectIds = new Set(skipProjectIds.map(String));
    this.maxProjects = Math.max(1, Number(maxProjects) || 200);
    this.maxPipelinesPerProject = Math.max(1, Number(maxPipelinesPerProject) || 500);
    this.maxSchedulesPerProject = Math.max(1, Number(maxSchedulesPerProject) || 100);
    this.maxBranchesPerProject = Math.max(1, Number(maxBranchesPerProject) || 500);
    this.maxJobsPerProject = Math.max(1, Number(maxJobsPerProject) || 500);
    this.maxPages = Math.max(1, Number(maxPages) || 20);
    this.concurrency = Math.max(1, Number(concurrency) || 4);
    this.requestTimeoutMs = Math.max(1000, Number(requestTimeoutMs) || 30000);
    this.provider = "gitlab";
    this.lastErrors = [];
  }

  async request(path, options = {}) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const requestId = `gitlab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      let response;
      try {
        response = await fetch(`${this.baseUrl}/api/v4${path}`, {
          ...options,
          redirect: "manual",
          signal: AbortSignal.timeout(this.requestTimeoutMs),
          headers: { accept: "application/json", "content-type": "application/json", "private-token": this.token, ...(options.headers ?? {}) }
        });
      } catch (error) {
        throw new GitLabRequestError(`GitLab request failed for ${endpointCategory(path)}`, { endpoint: endpointCategory(path), classification: error?.name === "TimeoutError" ? "timeout" : "connection_error", requestId });
      }
      const contentType = response.headers?.get?.("content-type") ?? "";
      if (response.status >= 300 && response.status < 400) {
        throw new GitLabRequestError(`GitLab returned an unexpected redirect for ${endpointCategory(path)}`, { status: response.status, contentType, endpoint: endpointCategory(path), classification: "unexpected_redirect", requestId });
      }
      if (response.ok) {
        if (response.status === 204) return null;
        try {
          if (contentType && !/application\/json|\+json/i.test(contentType)) {
            throw new GitLabRequestError(`GitLab returned non-JSON content for ${endpointCategory(path)}`, { status: response.status, contentType, endpoint: endpointCategory(path), classification: "non_json_response", requestId });
          }
          return await response.json();
        } catch (error) {
          if (error instanceof GitLabRequestError) throw error;
          throw new GitLabRequestError(`GitLab returned invalid JSON for ${endpointCategory(path)}`, { status: response.status, contentType, endpoint: endpointCategory(path), classification: "invalid_json", requestId });
        }
      }
      const classification = response.status === 401 || response.status === 403 ? "authentication_or_authorization" : response.status === 404 ? "not_found" : response.status === 429 ? "rate_limited" : response.status >= 500 ? "upstream_error" : "http_error";
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) throw new GitLabRequestError(`GitLab API request failed for ${endpointCategory(path)}`, { status: response.status, contentType, endpoint: endpointCategory(path), classification, requestId });
      const retryAfter = Number(response.headers.get("retry-after") ?? 0);
      const delay = Math.min(5000, Math.max(100, retryAfter * 1000 || 250 * (attempt + 1) + Math.floor(Math.random() * 100)));
      log("warn", "gitlab_request_retry", { endpoint: endpointCategory(path), status: response.status, attempt: attempt + 1, delayMs: delay, requestId });
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  async requestAll(path, maxPages = this.maxPages) {
    const separator = path.includes("?") ? "&" : "?";
    const firstPage = asArray(await this.request(`${path}${separator}per_page=100&page=1`));
    if (maxPages <= 1 || firstPage.length < 100) return firstPage;
    const pageNumbers = Array.from({ length: maxPages - 1 }, (_, index) => index + 2);
    const pages = await mapWithConcurrency(pageNumbers, Math.min(this.concurrency, 12), (page) => this.request(`${path}${separator}per_page=100&page=${page}`).then(asArray));
    const values = [...firstPage];
    for (const batch of pages) {
      values.push(...batch);
      if (batch.length < 100) break;
    }
    return values;
  }

  listGroups() {
    const groupsRequest = this.groupIds.length
      ? Promise.all(this.groupIds.map((groupId) => this.request(`/groups/${encodeURIComponent(groupId)}`)))
      : this.requestAll(`/groups?top_level_only=${this.onlyTopLevel}`);
    return groupsRequest.then((groups) => asArray(groups).filter((group) => {
      const id = String(group.id);
      return !this.skipGroupIds.has(id) && (!this.onlyGroupIds.size || this.onlyGroupIds.has(id));
    }));
  }

  async listProjects(groups = []) {
    const source = await Promise.all(groups.map(async (group) => {
      const values = await this.requestAll(`/groups/${encodeURIComponent(group.id)}/projects?include_subgroups=${this.includeSubgroups}&with_shared=false&order_by=last_activity_at&sort=desc`);
      return asArray(values).filter((project) => !this.skipProjectIds.has(String(project.id))).map((project) => ({ ...project, __groupId: group.id, __groupName: group.name }));
    }));
    return source.flat();
  }

  listPipelines(projectId) {
    const updatedAfter = new Date(Date.now() - Math.max(1, this.historyDays) * 86_400_000).toISOString();
    return this.requestAll(`/projects/${encodeURIComponent(projectId)}/pipelines?order_by=updated_at&sort=desc&updated_after=${encodeURIComponent(updatedAfter)}`, Math.ceil(this.maxPipelinesPerProject / 100)).then((items) => items.slice(0, this.maxPipelinesPerProject));
  }

  listLatestPipeline(projectId) {
    return this.request(`/projects/${encodeURIComponent(projectId)}/pipelines?order_by=updated_at&sort=desc&per_page=1&page=1`).then((items) => asArray(items)[0] ?? null);
  }

  listSchedules(projectId) {
    return this.requestAll(`/projects/${encodeURIComponent(projectId)}/pipeline_schedules`, Math.ceil(this.maxSchedulesPerProject / 100)).then((items) => items.slice(0, this.maxSchedulesPerProject));
  }

  listBranches(projectId) {
    return this.requestAll(`/projects/${encodeURIComponent(projectId)}/repository/branches?order_by=updated`, Math.ceil(this.maxBranchesPerProject / 100)).then((items) => items.slice(0, this.maxBranchesPerProject));
  }

  listJobs(projectId) {
    return this.requestAll(`/projects/${encodeURIComponent(projectId)}/jobs?order_by=updated_at&sort=desc`, Math.ceil(this.maxJobsPerProject / 100)).then((items) => items.slice(0, this.maxJobsPerProject));
  }

  pipelineActionById(projectId, pipelineId, action) {
    const allowed = { retry: "retry", cancel: "cancel" };
    if (!allowed[action]) throw new Error("Unsupported pipeline action");
    return this.request(`/projects/${encodeURIComponent(projectId)}/pipelines/${encodeURIComponent(pipelineId)}/${allowed[action]}`, { method: "POST" });
  }

  scheduleActionById(projectId, scheduleId, action) {
    const allowed = { play: "play", takeOwnership: "take_ownership" };
    if (!allowed[action]) throw new Error("Unsupported schedule action");
    return this.request(`/projects/${encodeURIComponent(projectId)}/pipeline_schedules/${encodeURIComponent(scheduleId)}/${allowed[action]}`, { method: "POST" });
  }

  startPipeline(projectId, branch, variables = {}) {
    return this.request(`/projects/${encodeURIComponent(projectId)}/pipeline`, { method: "POST", body: JSON.stringify({ ref: branch, variables: Object.entries(variables).map(([key, value]) => ({ key, value: String(value) })) }) });
  }

  async downloadArtifact(itemOrProjectId, maybeJobId) {
    const projectId = typeof itemOrProjectId === "object" ? itemOrProjectId.projectId : itemOrProjectId;
    const jobId = typeof itemOrProjectId === "object" ? itemOrProjectId.jobId : maybeJobId;
    const artifactPath = typeof itemOrProjectId === "object" ? itemOrProjectId.artifactPath : null;
    const suffix = artifactPath ? `/artifacts/${String(artifactPath).split("/").map(encodeURIComponent).join("/")}` : "/artifacts";
    const response = await fetch(`${this.baseUrl}/api/v4/projects/${encodeURIComponent(projectId)}/jobs/${encodeURIComponent(jobId)}${suffix}`, { headers: { "private-token": this.token } });
    if (!response.ok) throw new Error(`GitLab API ${response.status} while downloading artifact`);
    return { contentType: response.headers.get("content-type") ?? "application/octet-stream", bytes: Buffer.from(await response.arrayBuffer()) };
  }

  async loadWorkspace() {
    this.lastErrors = [];
    const startedAt = Date.now();
    log("info", "gitlab_sync_start", { baseUrl: this.baseUrl, historyDays: this.historyDays, groupScope: this.groupIds.length ? "configured" : "accessible_top_level_groups" });
    const groups = await this.listGroups();
    const sourceProjects = asArray(await this.listProjects(groups)).slice(0, this.maxProjects);
    log("info", "gitlab_projects_discovered", { groups: groups.length, projects: sourceProjects.length, truncated: sourceProjects.length >= this.maxProjects });
    const projects = sourceProjects.map((project) => ({
      id: String(project.id),
      provider: this.provider,
      providerLabel: "GitLab CI",
      groupId: String(project.__groupId ?? project.namespace?.id ?? ""),
      group: project.__groupName ?? project.namespace?.full_path ?? "",
      name: project.name,
      path: projectRef(project),
      namespace: project.namespace?.full_path ?? project.namespace?.name ?? "",
      topics: project.topics ?? project.tag_list ?? [],
      defaultBranch: project.default_branch ?? "",
      visibility: project.visibility ?? "private",
      lastActivityAt: project.last_activity_at,
      webUrl: project.web_url
    }));
    const records = await mapWithConcurrency(sourceProjects, this.concurrency, async (project, index) => {
      const projectId = project.id;
      const load = async (category, fn, fallback) => {
        try { return await fn(); } catch (error) {
          const detail = { provider: this.provider, projectId: String(projectId), endpoint: category, status: error.status ?? null, classification: error.classification ?? "provider_error", message: error.message, requestId: error.requestId ?? "" };
          this.lastErrors.push(detail);
          log("warn", "gitlab_partial_failure", detail);
          return fallback;
        }
      };
      const [historicalPipelines, latestPipeline, schedules, branches, jobs] = await Promise.all([
        load("pipelines", () => this.listPipelines(projectId), []),
        load("latest_pipeline", () => this.listLatestPipeline(projectId), null),
        load("schedules", () => this.listSchedules(projectId), []),
        load("branches", () => this.listBranches(projectId), []),
        load("jobs", () => this.listJobs(projectId), [])
      ]);
      const pipelines = [...asArray(historicalPipelines), ...(latestPipeline ? [latestPipeline] : [])].filter((pipeline, index, values) => values.findIndex((item) => String(item.id) === String(pipeline.id)) === index);
      const projectName = projects[index]?.name ?? project.name;
      const normalizedPipelines = asArray(pipelines).map((pipeline) => ({
        id: `gitlab-${projectId}-${pipeline.id}`,
        provider: this.provider,
        providerLabel: "GitLab CI",
        groupId: String(project.__groupId ?? project.namespace?.id ?? ""),
        projectId: String(projectId),
        group: project.__groupName ?? project.namespace?.full_path ?? "",
        pipelineId: pipeline.id,
        project: projectName,
        branch: pipeline.ref ?? "",
        source: pipeline.source ?? "unknown",
        coverage: pipeline.coverage,
        status: pipeline.status ?? "unknown",
        durationSec: Math.round(pipeline.duration ?? 0),
        startedAt: pipeline.updated_at ?? pipeline.created_at,
        updatedAt: pipeline.updated_at,
        topics: projects[index]?.topics ?? [],
        changedFiles: 0,
        failedTests: 0,
        flakyTests: 0,
        vulnerabilities: { critical: 0, high: 0 },
        deploys: 0,
        owner: project.namespace?.full_path ?? "GitLab",
        commit: shortSha(pipeline.sha),
        failureSignature: null,
        webUrl: pipeline.web_url,
        risk: calculateRisk({ status: pipeline.status, failedTests: 0, flakyTests: 0, vulnerabilities: { critical: 0, high: 0 }, durationSec: pipeline.duration ?? 0, changedFiles: 0 })
      }));
      const normalizedSchedules = asArray(schedules).map((schedule) => ({
        id: `gitlab-${projectId}-schedule-${schedule.id}`,
        provider: this.provider,
        providerLabel: "GitLab CI",
        groupId: String(project.__groupId ?? project.namespace?.id ?? ""),
        scheduleId: schedule.id,
        projectId: String(projectId),
        group: project.__groupName ?? project.namespace?.full_path ?? "",
        project: projectName,
        description: schedule.description ?? "Pipeline schedule",
        ref: schedule.ref ?? "",
        cron: schedule.cron ?? "",
        active: Boolean(schedule.active),
        nextRunAt: schedule.next_run_at,
        lastPipelineStatus: schedule.last_pipeline?.status ?? "never",
        owner: schedule.owner?.name ?? schedule.owner?.username ?? "Unassigned",
        webUrl: project.web_url
      }));
      const normalizedBranches = asArray(branches).map((branch) => ({
        id: `gitlab-${projectId}-branch-${branch.name}`,
        provider: this.provider,
        providerLabel: "GitLab CI",
        groupId: String(project.__groupId ?? project.namespace?.id ?? ""),
        projectId: String(projectId),
        group: project.__groupName ?? project.namespace?.full_path ?? "",
        project: projectName,
        name: branch.name,
        commit: shortSha(branch.commit?.id),
        pipelineStatus: "unknown",
        updatedAt: branch.commit?.committed_date,
        webUrl: `${project.web_url}/-/tree/${encodeURIComponent(branch.name)}`
      }));
      const normalizedJobs = asArray(jobs).map((job) => ({
        id: `gitlab-${projectId}-job-${job.id}`,
        provider: this.provider,
        providerLabel: "GitLab CI",
        groupId: String(project.__groupId ?? project.namespace?.id ?? ""),
        jobId: job.id,
        pipelineId: job.pipeline?.id,
        pipelineStatus: job.pipeline?.status,
        projectId: String(projectId),
        group: project.__groupName ?? project.namespace?.full_path ?? "",
        project: projectName,
        name: job.name,
        stage: job.stage ?? "",
        status: job.status ?? "unknown",
        durationSec: Math.round(job.duration ?? 0),
        runner: job.runner?.description ?? "shared runner",
        artifacts: job.artifacts?.length ?? 0,
        startedAt: job.started_at ?? job.created_at,
        webUrl: job.web_url
      }));
      const artifacts = normalizedJobs.flatMap((job) => asArray(jobs.find((item) => item.id === job.jobId)?.artifacts).map((artifact) => ({
        id: `gitlab-${projectId}-artifact-${job.jobId}-${artifact.filename}`,
        provider: this.provider,
        providerLabel: "GitLab CI",
        projectId: String(projectId),
        project: projectName,
        job: job.name,
        jobId: job.jobId,
        filename: artifact.filename,
        sizeBytes: artifact.size ?? 0,
        expireAt: artifact.expire_at,
        artifactPath: artifact.filename,
        downloadUrl: `/api/artifacts/${encodeURIComponent(`gitlab-${projectId}-artifact-${job.jobId}-${artifact.filename}`)}/download?provider=gitlab&projectId=${encodeURIComponent(projectId)}&jobId=${encodeURIComponent(job.jobId)}&artifactPath=${encodeURIComponent(artifact.filename)}`
      })));
      const failedByPipeline = new Map();
      for (const job of normalizedJobs.filter((item) => ["failed", "canceled", "canceling"].includes(item.status))) {
        const list = failedByPipeline.get(String(job.pipelineId)) ?? [];
        list.push(job);
        failedByPipeline.set(String(job.pipelineId), list);
      }
      for (const pipeline of normalizedPipelines) pipeline.failedJobs = failedByPipeline.get(String(pipeline.pipelineId)) ?? [];
      return { normalizedPipelines, normalizedSchedules, normalizedBranches, normalizedJobs, artifacts };
    });
    const pipelines = records.flatMap((record) => record.normalizedPipelines);
    const workspace = {
      dashboard: buildDashboard(pipelines),
      groups: groups.map((group) => ({ id: String(group.id), provider: this.provider, providerLabel: "GitLab CI", name: group.name, path: group.full_path, webUrl: group.web_url })),
      latestPipelines: projects.map((project) => pipelines.filter((pipeline) => pipeline.projectId === project.id).sort((a, b) => new Date(b.startedAt ?? 0) - new Date(a.startedAt ?? 0))[0]).filter(Boolean),
      projects,
      schedules: records.flatMap((record) => record.normalizedSchedules),
      branches: records.flatMap((record) => record.normalizedBranches),
      jobs: records.flatMap((record) => record.normalizedJobs),
      artifacts: records.flatMap((record) => record.artifacts)
    };
    workspace.providerErrors = this.lastErrors;
    log("info", "gitlab_sync_complete", { groups: groups.length, projects: projects.length, pipelines: pipelines.length, latestPipelines: workspace.latestPipelines.length, partialFailures: this.lastErrors.length, durationMs: Date.now() - startedAt });
    return workspace;
  }

  pipelineAction(item, action) {
    return this.pipelineActionById(item.projectId, item.pipelineId, action);
  }

  scheduleAction(item, action) {
    return this.scheduleActionById(item.projectId, item.scheduleId, action);
  }

  startPipelineAction(item) {
    return this.startPipeline(item.projectId, item.branch, item.variables ?? {});
  }
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const output = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return output;
}
