import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCanonicalEvent, validateCanonicalEvent } from "../src/ingest.js";

test("canonical ingestion accepts an arbitrary CI provider", () => {
  const event = normalizeCanonicalEvent("circleci", {
    pipeline: { id: "901", project: "checkout", branch: "main", status: "success", commit: "abcdef123456" },
    jobs: [{ id: "job-1", name: "test", status: "success" }]
  });
  assert.equal(event.dashboard.pipelines[0].provider, "circleci");
  assert.equal(event.dashboard.pipelines[0].commit, "abcdef1");
  assert.equal(event.jobs[0].provider, "circleci");
});

test("canonical ingestion rejects events without identity", () => {
  assert.equal(validateCanonicalEvent({ pipeline: { project: "checkout" } }), "pipeline id is required");
  assert.equal(validateCanonicalEvent({ pipeline: { id: "901" } }), "project or repository is required");
});
