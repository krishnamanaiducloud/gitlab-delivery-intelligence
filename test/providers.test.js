import test from "node:test";
import assert from "node:assert/strict";
import { createConfiguredProviders, GitHubClient, JenkinsClient, mergeWorkspaces } from "../src/providers.js";

function jsonResponse(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => "application/json" }, json: async () => payload };
}

test("configured provider adapters can be selected together", () => {
  const providers = createConfiguredProviders({
    DELIVERY_PROVIDERS: "gitlab,github,jenkins",
    GITLAB_TOKEN: "test",
    GITLAB_GROUP_ID: "1",
    GITHUB_TOKEN: "test",
    GITHUB_OWNER: "acme",
    JENKINS_BASE_URL: "https://jenkins.example.test",
    JENKINS_USER: "reader",
    JENKINS_TOKEN: "test"
  });
  assert.deepEqual(providers.map((provider) => provider.provider), ["gitlab", "github", "jenkins"]);
});

test("GitLab dashboard compatibility settings are accepted", () => {
  const [provider] = createConfiguredProviders({ GITLAB_API_TOKEN: "test", GITLAB_GROUP_IDS: "10,20", GITLAB_GROUP_INCLUDE_SUBGROUPS: "false", GITLAB_GROUP_ONLY_IDS: "10", GITLAB_GROUP_SKIP_IDS: "20", GITLAB_PROJECT_SKIP_IDS: "99" });
  assert.equal(provider.provider, "gitlab");
  assert.deepEqual(provider.groupIds, ["10", "20"]);
  assert.equal(provider.includeSubgroups, false);
  assert.deepEqual([...provider.onlyGroupIds], ["10"]);
  assert.deepEqual([...provider.skipProjectIds], ["99"]);
});

test("GitLab activates with the legacy token and base URL without a group ID", () => {
  const [provider] = createConfiguredProviders({ GITLAB_API_TOKEN: "test", GITLAB_BASE_URL: "https://gitlab.example.test" });
  assert.equal(provider.provider, "gitlab");
  assert.deepEqual(provider.groupIds, []);
});

test("provider workspaces merge into one dashboard", () => {
  const providers = [{ provider: "gitlab" }, { provider: "github" }];
  const workspace = mergeWorkspaces([
    { dashboard: { pipelines: [{ id: "gitlab-1", project: "api", status: "success", durationSec: 10, deploys: 0, failedTests: 0, flakyTests: 0, changedFiles: 0, vulnerabilities: { critical: 0, high: 0 } }] }, projects: [{ id: "g1" }], schedules: [], branches: [], jobs: [], artifacts: [] },
    { dashboard: { pipelines: [{ id: "github-1", project: "web", status: "failed", durationSec: 20, deploys: 0, failedTests: 1, flakyTests: 0, changedFiles: 0, vulnerabilities: { critical: 0, high: 0 } }] }, projects: [{ id: "h1" }], schedules: [], branches: [], jobs: [], artifacts: [] }
  ], providers);
  assert.deepEqual(workspace.providers, ["gitlab", "github"]);
  assert.equal(workspace.dashboard.pipelines.length, 2);
  assert.equal(workspace.projects.length, 2);
});

test("GitHub Actions fixture loads projects, runs, jobs, workflows, branches, and artifacts", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/repos/acme/web") return jsonResponse({ full_name: "acme/web", name: "web", owner: { login: "acme" }, default_branch: "main", private: true, updated_at: "2026-12-01T12:00:00Z", html_url: "https://github.test/acme/web" });
    if (url.pathname.endsWith("/actions/runs")) return jsonResponse({ workflow_runs: [{ id: 11, name: "CI", status: "completed", conclusion: "success", head_branch: "main", run_started_at: "2026-12-01T11:00:00Z", updated_at: "2026-12-01T11:04:00Z", head_sha: "abcdef123456", html_url: "https://github.test/run/11" }, { id: 12, name: "CI", status: "completed", conclusion: "failure", head_branch: "feature/x", run_started_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:08:00Z", head_sha: "fedcba654321", html_url: "https://github.test/run/12" }] });
    if (url.pathname.endsWith("/actions/workflows")) return jsonResponse({ workflows: [{ id: 5, name: "CI", state: "active", html_url: "https://github.test/workflow/5" }] });
    if (url.pathname.endsWith("/branches")) return jsonResponse([{ name: "main", commit: { sha: "abcdef123456" } }]);
    if (url.pathname.endsWith("/actions/artifacts")) return jsonResponse({ artifacts: [{ id: 8, name: "report.zip", size_in_bytes: 100, expires_at: "2027-01-01T00:00:00Z", workflow_run: { id: 11, head_branch: "main" } }] });
    if (url.pathname.endsWith("/actions/runs/11/jobs")) return jsonResponse({ jobs: [{ id: 101, name: "test", status: "completed", conclusion: "success", started_at: "2026-12-01T11:00:00Z", completed_at: "2026-12-01T11:04:00Z", html_url: "https://github.test/job/101" }] });
    if (url.pathname.endsWith("/actions/runs/12/jobs")) return jsonResponse({ jobs: [{ id: 102, name: "test", status: "completed", conclusion: "failure", started_at: "2026-12-01T10:00:00Z", completed_at: "2026-12-01T10:08:00Z", html_url: "https://github.test/job/102" }] });
    throw new Error(`unexpected GitHub request ${url}`);
  };
  try {
    const workspace = await new GitHubClient({ baseUrl: "https://github.test", token: "test", repositories: ["acme/web"], historyDays: 30 }).loadWorkspace();
    assert.equal(workspace.projects.length, 1);
    assert.equal(workspace.dashboard.pipelines.length, 2);
    assert.equal(workspace.jobs.length, 2);
    assert.equal(workspace.schedules.length, 1);
    assert.equal(workspace.artifacts.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Jenkins fixture loads builds, schedules, jobs, and artifacts", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/job/folder/job/app/api/json") return jsonResponse({ name: "app", fullName: "folder/app", url: "https://jenkins.test/job/folder/job/app/", buildable: true, triggers: [{ spec: "H * * * *" }], lastBuild: { number: 4, result: "SUCCESS", timestamp: Date.now(), duration: 120000, building: false }, builds: [{ number: 4, result: "SUCCESS", timestamp: Date.now(), duration: 120000, building: false, url: "https://jenkins.test/job/4", artifacts: [{ fileName: "app.tgz", relativePath: "app.tgz", size: 128 }] }, { number: 3, result: "FAILURE", timestamp: Date.now() - 60_000, duration: 60000, building: false, url: "https://jenkins.test/job/3", artifacts: [] }] });
    throw new Error(`unexpected Jenkins request ${url}`);
  };
  try {
    const workspace = await new JenkinsClient({ baseUrl: "https://jenkins.test", user: "reader", token: "test", jobs: ["folder/app"], historyDays: 30 }).loadWorkspace();
    assert.equal(workspace.projects.length, 1);
    assert.equal(workspace.dashboard.pipelines.length, 2);
    assert.equal(workspace.schedules.length, 1);
    assert.equal(workspace.jobs.length, 2);
    assert.equal(workspace.artifacts.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
