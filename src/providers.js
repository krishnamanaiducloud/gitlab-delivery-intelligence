import { buildDashboard, calculateRisk, normalizePipelineStatus } from "./domain.js";
import { GitLabClient } from "./gitlab.js";

const asArray = (value) => Array.isArray(value) ? value : [];
const shortSha = (value) => String(value ?? "").slice(0, 7);
const safeName = (value, fallback = "unknown") => String(value ?? fallback);

function githubStatus(run) {
  return normalizePipelineStatus(run.status === "completed" ? run.conclusion : run.status);
}

export class GitHubClient {
  constructor({ baseUrl = "https://api.github.com", token, owner, organization, repositories, historyDays = 30 }) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = token;
    this.owner = owner;
    this.organization = organization;
    this.repositories = repositories;
    this.historyDays = historyDays;
    this.provider = "github";
  }

  async request(path, options = {}) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...options,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        ...(options.headers ?? {})
      }
    });
    if (!response.ok) throw new Error(`GitHub API ${response.status} for ${path}`);
    return response.status === 204 ? null : response.json();
  }

  repoPath(repository) { return `/repos/${repository.full_name ?? repository}`; }

  async listProjects() {
    if (this.repositories.length) {
      return Promise.all(this.repositories.map((repository) => this.request(`/repos/${repository}`)));
    }
    const endpoint = this.organization
      ? `/orgs/${encodeURIComponent(this.organization)}/repos?per_page=100&sort=updated&direction=desc`
      : `/users/${encodeURIComponent(this.owner)}/repos?per_page=100&sort=updated&direction=desc`;
    return this.request(endpoint);
  }

  listRuns(repository) {
    const updatedAfter = new Date(Date.now() - Math.max(1, this.historyDays) * 86_400_000).toISOString();
    return this.request(`${this.repoPath(repository)}/actions/runs?per_page=50&created=>${encodeURIComponent(updatedAfter)}`)
      .then((payload) => asArray(payload?.workflow_runs));
  }

  listBranches(repository) {
    return this.request(`${this.repoPath(repository)}/branches?per_page=100`).catch(() => []);
  }

  listWorkflows(repository) {
    return this.request(`${this.repoPath(repository)}/actions/workflows?per_page=100`).then((payload) => asArray(payload?.workflows)).catch(() => []);
  }

  async listJobs(repository, runs) {
    const selected = runs.slice(0, 15);
    const values = await Promise.all(selected.map(async (run) => {
      const payload = await this.request(`${this.repoPath(repository)}/actions/runs/${run.id}/jobs?per_page=100`).catch(() => ({ jobs: [] }));
      return asArray(payload?.jobs).map((job) => ({ ...job, pipelineId: job.run_id ?? job.pipeline_id ?? run.id }));
    }));
    return values.flat();
  }

  async listArtifacts(repository) {
    const payload = await this.request(`${this.repoPath(repository)}/actions/artifacts?per_page=100`).catch(() => ({ artifacts: [] }));
    return asArray(payload?.artifacts);
  }

  async loadWorkspace() {
    const sourceProjects = asArray(await this.listProjects());
    const projects = sourceProjects.map((project) => ({
      id: `github-${project.full_name}`,
      provider: this.provider,
      providerLabel: "GitHub Actions",
      providerProjectId: project.full_name,
      name: project.name,
      path: project.full_name,
      namespace: project.owner?.login ?? "GitHub",
      defaultBranch: project.default_branch ?? "main",
      visibility: project.visibility ?? (project.private ? "private" : "public"),
      lastActivityAt: project.updated_at,
      webUrl: project.html_url
    }));
    const records = await Promise.all(sourceProjects.map(async (project, index) => {
      const [runs, workflows, branches, artifacts] = await Promise.all([
        this.listRuns(project),
        this.listWorkflows(project),
        this.listBranches(project),
        this.listArtifacts(project)
      ]);
      const jobs = await this.listJobs(project, runs);
      const projectName = projects[index]?.name ?? project.name;
      const projectId = project.full_name;
      const normalizedPipelines = runs.map((run) => {
        const status = githubStatus(run);
        const pipeline = {
          id: `github-${projectId}-${run.id}`,
          provider: this.provider,
          providerLabel: "GitHub Actions",
          projectId,
          pipelineId: run.id,
          project: projectName,
          branch: run.head_branch ?? "",
          status,
          source: run.event,
          topics: projects[index]?.topics ?? [],
          durationSec: run.run_started_at && run.updated_at ? Math.max(0, Math.round((new Date(run.updated_at) - new Date(run.run_started_at)) / 1000)) : 0,
          startedAt: run.run_started_at ?? run.updated_at,
          updatedAt: run.updated_at,
          changedFiles: 0,
          failedTests: 0,
          flakyTests: 0,
          vulnerabilities: { critical: 0, high: 0 },
          deploys: 0,
          owner: project.owner?.login ?? "GitHub",
          commit: shortSha(run.head_sha),
          failureSignature: status === "failed" ? `${run.name ?? "workflow"} / ${run.conclusion ?? "failed"}` : null,
          webUrl: run.html_url,
          workflow: run.name,
          risk: calculateRisk({ status, failedTests: 0, flakyTests: 0, vulnerabilities: { critical: 0, high: 0 }, durationSec: 0, changedFiles: 0 })
        };
        return pipeline;
      });
      const normalizedSchedules = workflows.map((workflow) => ({
        id: `github-${projectId}-workflow-${workflow.id}`,
        provider: this.provider,
        providerLabel: "GitHub Actions",
        scheduleId: workflow.id,
        projectId,
        project: projectName,
        description: workflow.name,
        ref: project.default_branch ?? "main",
        cron: "workflow_dispatch / schedule",
        active: workflow.state === "active",
        nextRunAt: null,
        lastPipelineStatus: "unknown",
        owner: project.owner?.login ?? "GitHub",
        webUrl: workflow.html_url
      }));
      const normalizedBranches = branches.map((branch) => ({
        id: `github-${projectId}-branch-${branch.name}`,
        provider: this.provider,
        providerLabel: "GitHub Actions",
        projectId,
        project: projectName,
        name: branch.name,
        commit: shortSha(branch.commit?.sha),
        pipelineStatus: "unknown",
        updatedAt: null,
        webUrl: `${project.html_url}/tree/${encodeURIComponent(branch.name)}`
      }));
      const normalizedJobs = jobs.map((job) => ({
        id: `github-${projectId}-job-${job.id}`,
        provider: this.provider,
        providerLabel: "GitHub Actions",
        jobId: job.id,
        pipelineId: job.pipelineId ?? job.run_id ?? job.workflow_run_id,
        projectId,
        project: projectName,
        name: job.name,
        stage: job.status ?? "job",
        status: job.conclusion ?? job.status ?? "unknown",
        durationSec: job.started_at && job.completed_at ? Math.max(0, Math.round((new Date(job.completed_at) - new Date(job.started_at)) / 1000)) : 0,
        runner: job.runner_name ?? job.labels?.join(", ") ?? "GitHub-hosted",
        artifacts: 0,
        startedAt: job.started_at,
        webUrl: job.html_url
      }));
      const normalizedArtifacts = artifacts.map((artifact) => ({
        id: `github-${projectId}-artifact-${artifact.id}`,
        provider: this.provider,
        providerLabel: "GitHub Actions",
        artifactId: artifact.id,
        projectId,
        project: projectName,
        job: artifact.workflow_run?.head_branch ?? "Actions run",
        jobId: artifact.workflow_run?.id ?? artifact.id,
        filename: artifact.name,
        sizeBytes: artifact.size_in_bytes ?? 0,
        expireAt: artifact.expires_at,
        downloadUrl: `/api/artifacts/${encodeURIComponent(`github-${projectId}-artifact-${artifact.id}`)}/download?provider=github&projectId=${encodeURIComponent(projectId)}&artifactId=${encodeURIComponent(artifact.id)}`
      }));
      return { normalizedPipelines, normalizedSchedules, normalizedBranches, normalizedJobs, artifacts: normalizedArtifacts };
    }));
    return {
      dashboard: buildDashboard(records.flatMap((record) => record.normalizedPipelines)),
      projects,
      schedules: records.flatMap((record) => record.normalizedSchedules),
      branches: records.flatMap((record) => record.normalizedBranches),
      jobs: records.flatMap((record) => record.normalizedJobs),
      artifacts: records.flatMap((record) => record.artifacts)
    };
  }

  async pipelineAction(item, action) {
    const base = `${this.repoPath(item.projectId)}/actions/runs/${encodeURIComponent(item.pipelineId)}`;
    if (action === "retry") return this.request(`${base}/rerun-failed-jobs`, { method: "POST" });
    if (action === "cancel") return this.request(`${base}/cancel`, { method: "POST" });
    throw new Error("Unsupported GitHub pipeline action");
  }

  async scheduleAction(item, action) {
    if (action === "takeOwnership") throw new Error("GitHub Actions does not have schedule ownership");
    if (action !== "play") throw new Error("Unsupported GitHub workflow action");
    return this.request(`${this.repoPath(item.projectId)}/actions/workflows/${encodeURIComponent(item.scheduleId)}/dispatches`, { method: "POST", body: JSON.stringify({ ref: item.ref ?? "main" }) });
  }

  async downloadArtifact(item) {
    const response = await fetch(`${this.baseUrl}${this.repoPath(item.projectId)}/actions/artifacts/${encodeURIComponent(item.artifactId)}/zip`, { headers: { authorization: `Bearer ${this.token}`, accept: "application/vnd.github+json" } });
    if (!response.ok) throw new Error(`GitHub API ${response.status} while downloading artifact`);
    return { contentType: response.headers.get("content-type") ?? "application/zip", bytes: Buffer.from(await response.arrayBuffer()) };
  }
}

function jenkinsJobPath(name) {
  return String(name).split("/").filter(Boolean).map((part) => `job/${encodeURIComponent(part)}`).join("/");
}

function jenkinsStatus(build) {
  if (build.building) return "running";
  if (build.result === "NOT_BUILT") return "skipped";
  return normalizePipelineStatus(build.result ?? "pending");
}

export class JenkinsClient {
  constructor({ baseUrl, user, token, jobs = [], historyDays = 30 }) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.user = user;
    this.token = token;
    this.jobs = jobs;
    this.historyDays = historyDays;
    this.provider = "jenkins";
    this.crumb = null;
  }

  authHeaders() { return { authorization: `Basic ${Buffer.from(`${this.user}:${this.token}`).toString("base64")}`, "content-type": "application/json" }; }

  async request(path, options = {}) {
    const response = await fetch(`${this.baseUrl}/${path.replace(/^\//, "")}`, { ...options, headers: { ...this.authHeaders(), ...(options.headers ?? {}) } });
    if (!response.ok) throw new Error(`Jenkins API ${response.status} for ${path}`);
    return response.status === 204 ? null : response.json();
  }

  async action(path, options = {}) {
    if (!this.crumb) {
      try { this.crumb = await this.request("crumbIssuer/api/json"); } catch { this.crumb = null; }
    }
    const headers = this.crumb?.crumb ? { [this.crumb.crumbRequestField]: this.crumb.crumb } : {};
    const response = await fetch(`${this.baseUrl}/${path.replace(/^\//, "")}`, { method: "POST", ...options, headers: { ...this.authHeaders(), ...headers, ...(options.headers ?? {}) } });
    if (!response.ok) throw new Error(`Jenkins API ${response.status} for ${path}`);
    return { status: response.status };
  }

  async listProjects() {
    const tree = "name,fullName,url,description,buildable,triggers[spec],lastBuild[number,result,timestamp,duration,building],builds[number,result,timestamp,duration,building,url,artifacts[fileName,relativePath,size]]";
    if (this.jobs.length) return Promise.all(this.jobs.map((job) => this.request(`${jenkinsJobPath(job)}/api/json?tree=${tree}`)));
    const root = await this.request(`api/json?tree=jobs[${tree}]`);
    return asArray(root?.jobs);
  }

  async loadWorkspace() {
    const sourceProjects = asArray(await this.listProjects());
    const projects = sourceProjects.map((project) => ({
      id: `jenkins-${project.fullName ?? project.name}`,
      provider: this.provider,
      providerLabel: "Jenkins",
      providerProjectId: project.fullName ?? project.name,
      name: project.name,
      path: project.fullName ?? project.name,
      namespace: "Jenkins",
      defaultBranch: "pipeline",
      visibility: "configured",
      lastActivityAt: project.lastBuild?.timestamp ? new Date(project.lastBuild.timestamp).toISOString() : null,
      webUrl: project.url
    }));
    const pipelines = [];
    const jobs = [];
    const schedules = [];
    const artifacts = [];
    for (const [index, project] of sourceProjects.entries()) {
      const projectName = projects[index]?.name ?? project.name;
      const projectId = project.fullName ?? project.name;
      schedules.push(...asArray(project.triggers).filter((trigger) => trigger.spec).map((trigger, triggerIndex) => ({
        id: `jenkins-${projectId}-schedule-${triggerIndex}`,
        provider: this.provider,
        providerLabel: "Jenkins",
        scheduleId: triggerIndex,
        projectId,
        project: projectName,
        description: project.description ?? projectName,
        ref: "pipeline",
        cron: trigger.spec,
        active: Boolean(project.buildable),
        nextRunAt: null,
        lastPipelineStatus: project.lastBuild?.result ? jenkinsStatus(project.lastBuild) : "never",
        owner: "Jenkins",
        webUrl: project.url
      })));
      const builds = asArray(project.builds).filter((build) => !build.timestamp || build.timestamp >= Date.now() - Math.max(1, this.historyDays) * 86_400_000);
      for (const build of builds) {
        const status = jenkinsStatus(build);
        const id = `jenkins-${projectId}-build-${build.number}`;
        pipelines.push({
          id,
          provider: this.provider,
          providerLabel: "Jenkins",
          projectId,
          pipelineId: build.number,
          project: projectName,
          branch: "pipeline",
          status,
          durationSec: Math.round((build.duration ?? 0) / 1000),
          startedAt: build.timestamp ? new Date(build.timestamp).toISOString() : null,
          changedFiles: 0,
          failedTests: 0,
          flakyTests: 0,
          vulnerabilities: { critical: 0, high: 0 },
          deploys: 0,
          owner: "Jenkins",
          commit: "unknown",
          failureSignature: status === "failure" || status === "failed" ? `${projectName} / build-${build.number}` : null,
          webUrl: build.url ?? project.url,
          risk: calculateRisk({ status, failedTests: 0, flakyTests: 0, vulnerabilities: { critical: 0, high: 0 }, durationSec: Math.round((build.duration ?? 0) / 1000), changedFiles: 0 })
        });
        jobs.push({ id: `${id}-job`, provider: this.provider, providerLabel: "Jenkins", jobId: build.number, pipelineId: build.number, projectId, project: projectName, name: projectName, stage: "pipeline", status, durationSec: Math.round((build.duration ?? 0) / 1000), runner: "Jenkins agent", artifacts: asArray(build.artifacts).length, startedAt: build.timestamp ? new Date(build.timestamp).toISOString() : null, webUrl: build.url ?? project.url });
        artifacts.push(...asArray(build.artifacts).map((artifact) => ({
          id: `jenkins-${projectId}-artifact-${build.number}-${artifact.relativePath ?? artifact.fileName}`,
          provider: this.provider,
          providerLabel: "Jenkins",
          artifactId: artifact.relativePath ?? artifact.fileName,
          projectId,
          project: projectName,
          job: projectName,
          jobId: build.number,
          buildNumber: build.number,
          artifactPath: artifact.relativePath ?? artifact.fileName,
          filename: artifact.fileName ?? artifact.relativePath,
          sizeBytes: artifact.size ?? 0,
          expireAt: null,
          downloadUrl: `/api/artifacts/${encodeURIComponent(`jenkins-${projectId}-artifact-${build.number}-${artifact.relativePath ?? artifact.fileName}`)}/download?provider=jenkins&projectId=${encodeURIComponent(projectId)}&buildNumber=${encodeURIComponent(build.number)}&artifactPath=${encodeURIComponent(artifact.relativePath ?? artifact.fileName)}`
        })));
      }
    }
    return { dashboard: buildDashboard(pipelines), projects, schedules, branches: [], jobs, artifacts };
  }

  pipelineAction(item, action) {
    const path = `${jenkinsJobPath(item.projectId)}/${encodeURIComponent(item.pipelineId)}/${action === "cancel" ? "stop" : "rebuild"}`;
    return action === "retry" ? this.action(`${jenkinsJobPath(item.projectId)}/build`) : this.action(path);
  }

  scheduleAction(item, action) {
    if (action !== "play") throw new Error("Jenkins schedule ownership is unavailable");
    return this.action(`${jenkinsJobPath(item.projectId)}/build`);
  }

  async downloadArtifact(item) {
    const artifactPath = String(item.artifactPath ?? "").split("/").map(encodeURIComponent).join("/");
    const response = await fetch(`${this.baseUrl}/${jenkinsJobPath(item.projectId)}/${encodeURIComponent(item.buildNumber)}/artifact/${artifactPath}`, { headers: this.authHeaders() });
    if (!response.ok) throw new Error(`Jenkins API ${response.status} while downloading artifact`);
    return { contentType: response.headers.get("content-type") ?? "application/octet-stream", bytes: Buffer.from(await response.arrayBuffer()) };
  }
}

export function createConfiguredProviders(env = process.env) {
  const configured = new Map();
  const requested = String(env.DELIVERY_PROVIDERS ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  const hasGitLab = env.GITLAB_TOKEN || env.GITLAB_API_TOKEN;
  const hasGitHub = env.GITHUB_TOKEN && (env.GITHUB_REPOS || env.GITHUB_ORG || env.GITHUB_OWNER);
  const hasJenkins = env.JENKINS_BASE_URL && env.JENKINS_USER && env.JENKINS_TOKEN;
  if ((requested.includes("gitlab") || (!requested.length && hasGitLab))) configured.set("gitlab", new GitLabClient({
    baseUrl: env.GITLAB_BASE_URL ?? "https://gitlab.com",
    token: env.GITLAB_TOKEN ?? env.GITLAB_API_TOKEN,
    groupId: env.GITLAB_GROUP_ID,
    groupIds: String(env.GITLAB_GROUP_IDS ?? env.GITLAB_GROUP_ID ?? "").split(",").map((value) => value.trim()).filter(Boolean),
    historyDays: Number(env.PIPELINE_HISTORY_HISTORY_DAYS ?? env.PIPELINE_HISTORY_DAYS ?? env.GITLAB_PIPELINE_HISTORY_DAYS ?? 5),
    includeSubgroups: String(env.GITLAB_GROUP_INCLUDE_SUBGROUPS ?? "true") !== "false",
    onlyTopLevel: String(env.GITLAB_GROUP_ONLY_TOP_LEVEL ?? "true") !== "false",
    onlyGroupIds: String(env.GITLAB_GROUP_ONLY_IDS ?? "").split(",").map((value) => value.trim()).filter(Boolean),
    skipGroupIds: String(env.GITLAB_GROUP_SKIP_IDS ?? "").split(",").map((value) => value.trim()).filter(Boolean),
    skipProjectIds: String(env.GITLAB_PROJECT_SKIP_IDS ?? "").split(",").map((value) => value.trim()).filter(Boolean),
    maxProjects: Number(env.GITLAB_MAX_PROJECTS ?? 200),
    maxPipelinesPerProject: Number(env.GITLAB_MAX_PIPELINES_PER_PROJECT ?? 500),
    maxSchedulesPerProject: Number(env.GITLAB_MAX_SCHEDULES_PER_PROJECT ?? 100),
    maxBranchesPerProject: Number(env.GITLAB_MAX_BRANCHES_PER_PROJECT ?? 500),
    maxJobsPerProject: Number(env.GITLAB_MAX_JOBS_PER_PROJECT ?? 500),
    maxPages: Number(env.GITLAB_MAX_PAGES ?? 20),
    concurrency: Number(env.GITLAB_REQUEST_CONCURRENCY ?? 12),
    requestTimeoutMs: Number(env.GITLAB_REQUEST_TIMEOUT_MS ?? 30000)
  }));
  if ((requested.includes("github") || (!requested.length && hasGitHub)) && hasGitHub) configured.set("github", new GitHubClient({ baseUrl: env.GITHUB_BASE_URL ?? "https://api.github.com", token: env.GITHUB_TOKEN, owner: env.GITHUB_OWNER, organization: env.GITHUB_ORG, repositories: String(env.GITHUB_REPOS ?? "").split(",").map((value) => value.trim()).filter(Boolean), historyDays: Number(env.PIPELINE_HISTORY_DAYS ?? 30) }));
  if ((requested.includes("jenkins") || (!requested.length && hasJenkins)) && hasJenkins) configured.set("jenkins", new JenkinsClient({ baseUrl: env.JENKINS_BASE_URL, user: env.JENKINS_USER, token: env.JENKINS_TOKEN, jobs: String(env.JENKINS_JOBS ?? "").split(",").map((value) => value.trim()).filter(Boolean), historyDays: Number(env.PIPELINE_HISTORY_DAYS ?? 30) }));
  return [...configured.values()];
}

export function mergeWorkspaces(workspaces, providers, additionalProviders = []) {
  const all = workspaces.filter(Boolean);
  const pipelines = all.flatMap((workspace) => workspace.dashboard?.pipelines ?? []);
  const projects = all.flatMap((workspace) => workspace.projects ?? []);
  const latestPipelines = all.flatMap((workspace) => workspace.latestPipelines ?? []).length
    ? all.flatMap((workspace) => workspace.latestPipelines ?? [])
    : projects.map((project) => pipelines.filter((pipeline) => String(pipeline.projectId) === String(project.id) || pipeline.project === project.name).sort((a, b) => new Date(b.startedAt ?? 0) - new Date(a.startedAt ?? 0))[0]).filter(Boolean);
  const groups = all.flatMap((workspace) => workspace.groups ?? []).length
    ? all.flatMap((workspace) => workspace.groups ?? [])
    : [...new Map(projects.map((project) => [String(project.groupId ?? project.namespace), { id: String(project.groupId ?? project.namespace), provider: project.provider, providerLabel: project.providerLabel, name: project.group ?? project.namespace }])).values()];
  return {
    dashboard: buildDashboard(pipelines),
    groups,
    latestPipelines,
    projects,
    schedules: all.flatMap((workspace) => workspace.schedules ?? []),
    branches: all.flatMap((workspace) => workspace.branches ?? []),
    jobs: all.flatMap((workspace) => workspace.jobs ?? []),
    artifacts: all.flatMap((workspace) => workspace.artifacts ?? []),
    providerErrors: all.flatMap((workspace) => workspace.providerErrors ?? []),
    providers: [...new Set([...providers.map((provider) => provider.provider), ...additionalProviders])]
  };
}
