import { buildDashboard, calculateRisk } from "./domain.js";

const asArray = (value) => Array.isArray(value) ? value : [];
const shortSha = (value) => String(value ?? "").slice(0, 7);
const projectRef = (project) => project.path_with_namespace ?? project.path ?? project.name;

export class GitLabClient {
  constructor({ baseUrl, token, groupId, groupIds = [], historyDays = 30, includeSubgroups = true, onlyTopLevel = true, onlyGroupIds = [], skipGroupIds = [], skipProjectIds = [], maxProjects = 200, maxPipelinesPerProject = 500, maxSchedulesPerProject = 100, maxBranchesPerProject = 500, maxJobsPerProject = 500, maxPages = 20, concurrency = 4, requestTimeoutMs = 30000 }) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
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
  }

  async request(path, options = {}) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(`${this.baseUrl}/api/v4${path}`, { ...options, signal: AbortSignal.timeout(this.requestTimeoutMs), headers: { "content-type": "application/json", "private-token": this.token, ...(options.headers ?? {}) } });
      if (response.ok) return response.status === 204 ? null : response.json();
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) throw new Error(`GitLab API ${response.status} for ${path}`);
      const retryAfter = Number(response.headers.get("retry-after") ?? 0);
      await new Promise((resolve) => setTimeout(resolve, Math.min(2000, Math.max(100, retryAfter * 1000 || 250 * (attempt + 1)))));
    }
  }

  async requestAll(path, maxPages = this.maxPages) {
    const values = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const pageValues = await this.request(`${path}${separator}per_page=100&page=${page}`);
      const batch = asArray(pageValues);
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
    const groups = await this.listGroups();
    const sourceProjects = asArray(await this.listProjects(groups)).slice(0, this.maxProjects);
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
      const [pipelines, schedules, branches, jobs] = await Promise.all([
        this.listPipelines(projectId).catch(() => []),
        this.listSchedules(projectId).catch(() => []),
        this.listBranches(projectId).catch(() => []),
        this.listJobs(projectId).catch(() => [])
      ]);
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
        changedFiles: 0,
        failedTests: pipeline.status === "failed" ? 1 : 0,
        flakyTests: 0,
        vulnerabilities: { critical: 0, high: 0 },
        deploys: 0,
        owner: project.namespace?.full_path ?? "GitLab",
        commit: shortSha(pipeline.sha),
        failureSignature: null,
        webUrl: pipeline.web_url,
        risk: calculateRisk({ status: pipeline.status, failedTests: pipeline.status === "failed" ? 1 : 0, flakyTests: 0, vulnerabilities: { critical: 0, high: 0 }, durationSec: pipeline.duration ?? 0, changedFiles: 0 })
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
    return {
      dashboard: buildDashboard(pipelines),
      groups: groups.map((group) => ({ id: String(group.id), provider: this.provider, providerLabel: "GitLab CI", name: group.name, path: group.full_path, webUrl: group.web_url })),
      latestPipelines: projects.map((project) => pipelines.filter((pipeline) => pipeline.projectId === project.id).sort((a, b) => new Date(b.startedAt ?? 0) - new Date(a.startedAt ?? 0))[0]).filter(Boolean),
      projects,
      schedules: records.flatMap((record) => record.normalizedSchedules),
      branches: records.flatMap((record) => record.normalizedBranches),
      jobs: records.flatMap((record) => record.normalizedJobs),
      artifacts: records.flatMap((record) => record.artifacts)
    };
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
