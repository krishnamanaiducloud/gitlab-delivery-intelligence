import test from "node:test";
import assert from "node:assert/strict";
import { createConfiguredProviders, mergeWorkspaces } from "../src/providers.js";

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
