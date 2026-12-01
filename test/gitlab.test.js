import test from "node:test";
import assert from "node:assert/strict";
import { GitLabClient, GitLabRequestError } from "../src/gitlab.js";

function response(payload) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => payload };
}

test("GitLab loads accessible groups when no group ID is configured", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    requested.push(url.pathname + url.search);
    if (url.pathname === "/api/v4/groups") return response([{ id: 7, name: "Platform", full_path: "platform", web_url: "https://gitlab.test/groups/platform" }]);
    if (url.pathname === "/api/v4/groups/7/projects") return response([{ id: 42, name: "checkout", path_with_namespace: "platform/checkout", namespace: { id: 7, full_path: "platform" }, default_branch: "main", visibility: "private", web_url: "https://gitlab.test/platform/checkout" }]);
    if (url.pathname === "/api/v4/projects/42/pipelines") return response([{ id: 9001, ref: "main", source: "push", status: "success", duration: 12, updated_at: "2026-12-01T12:00:00Z", sha: "abcdef1234567", web_url: "https://gitlab.test/platform/checkout/-/pipelines/9001" }]);
    if (url.pathname === "/api/v4/projects/42/pipeline_schedules") return response([]);
    if (url.pathname === "/api/v4/projects/42/repository/branches") return response([{ name: "main", commit: { id: "abcdef1234567", committed_date: "2026-12-01T12:00:00Z" } }]);
    if (url.pathname === "/api/v4/projects/42/jobs") return response([{ id: 1, name: "test", stage: "test", status: "success", duration: 5, created_at: "2026-12-01T12:00:00Z", web_url: "https://gitlab.test/job/1", pipeline: { id: 9001, status: "success" }, artifacts: [] }]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const client = new GitLabClient({ baseUrl: "https://gitlab.test", token: "test", historyDays: 5 });
    const workspace = await client.loadWorkspace();
    assert.equal(workspace.groups.length, 1);
    assert.equal(workspace.projects.length, 1);
    assert.equal(workspace.dashboard.pipelines.length, 1);
    assert.equal(workspace.jobs.length, 1);
    assert.ok(requested.some((path) => path.startsWith("/api/v4/groups?top_level_only=true")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GitLab keeps the latest pipeline even when it is older than the history window", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/api/v4/groups") return response([{ id: 7, name: "Platform", full_path: "platform" }]);
    if (url.pathname === "/api/v4/groups/7/projects") return response([{ id: 42, name: "old-service", path_with_namespace: "platform/old-service", namespace: { id: 7, full_path: "platform" }, default_branch: "main", web_url: "https://gitlab.test/platform/old-service" }]);
    if (url.pathname === "/api/v4/projects/42/pipelines" && url.searchParams.get("per_page") === "1") return response([{ id: 7001, ref: "main", source: "push", status: "success", duration: 20, updated_at: "2026-01-01T12:00:00Z", sha: "oldest123456", web_url: "https://gitlab.test/p/42/-/pipelines/7001" }]);
    if (url.pathname === "/api/v4/projects/42/pipelines") return response([]);
    if (url.pathname === "/api/v4/projects/42/pipeline_schedules") return response([]);
    if (url.pathname === "/api/v4/projects/42/repository/branches") return response([]);
    if (url.pathname === "/api/v4/projects/42/jobs") return response([]);
    throw new Error(`unexpected request ${url}`);
  };
  try {
    const client = new GitLabClient({ baseUrl: "https://gitlab.test/api/v4/", token: "test", historyDays: 5 });
    const workspace = await client.loadWorkspace();
    assert.equal(client.baseUrl, "https://gitlab.test");
    assert.equal(workspace.dashboard.pipelines[0].pipelineId, 7001);
    assert.equal(workspace.latestPipelines[0].pipelineId, 7001);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GitLab rejects HTML and exposes a sanitized structured error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => name === "content-type" ? "text/html; charset=utf-8" : null },
    json: async () => { throw new Error("Unexpected token <"); }
  });
  try {
    const client = new GitLabClient({ baseUrl: "https://gitlab.test", token: "never-log-this" });
    await assert.rejects(() => client.request("/groups"), (error) => {
      assert.ok(error instanceof GitLabRequestError);
      assert.equal(error.classification, "non_json_response");
      assert.equal(error.contentType, "text/html; charset=utf-8");
      assert.doesNotMatch(error.message, /never-log-this|Unexpected token/);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
