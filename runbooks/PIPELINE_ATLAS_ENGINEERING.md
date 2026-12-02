# Pipeline Atlas Engineering Runbook

This runbook is the common operating contract for Codex, Claude Code, and human
contributors working on Pipeline Atlas. Follow it before changing provider
adapters, the dashboard UI, Helm, or release artifacts.

## Guardrails

- Never use production credentials in fixtures, tests, logs, browser code, or Git.
- Never call provider write APIs during validation. Keep `API_READ_ONLY=true`.
- Do not hardcode enterprise group IDs, project IDs, names, branches, or expected
  project counts.
- Keep provider failures visible and sanitized; an HTML login page is not an empty
  successful response.
- Preserve the canonical pipeline collection at `workspace.dashboard.pipelines`.
- Keep the production image non-root and shell-less; use the debug image only for
  diagnostics.

## Repository map

| Area | Source of truth |
|---|---|
| Provider adapters | `src/gitlab.js`, `src/providers.js`, `src/ingest.js` |
| Risk and dashboard metrics | `src/domain.js` |
| HTTP API and logging | `server.js` |
| Browser state and rendering | `public/app.js`, `public/index.html`, `public/modern.css` |
| Pipeline metrics and paging | `src/domain.js`, `src/pipeline-query.js`, `test/dashboard-http.test.js` |
| Provider and domain tests | `test/` |
| Helm chart | `deploy/helm/pipeline-atlas/` |
| Release docs | `README.md`, `docs/kubernetes.md`, chart `README.md` |

## Local validation

Run from the repository root. WSL may not have Node installed; the supported
fallback is the Node 24 container command below.

```bash
docker run --rm \
  -v /mnt/c/Mohan/my_repo/git-hub/pipeline-atlas:/app \
  -w /app node:24-alpine sh -lc \
  'node --check server.js && node --check src/gitlab.js && \
   node --check src/providers.js && node --check public/app.js && npm test'
```

The fixture suite must cover GitLab, GitHub Actions, Jenkins, and canonical
ingestion. It must include success, failure, running, canceled, unknown, old
latest-pipeline, HTML response, authentication failure, and partial failure cases.

Render every Helm profile:

```bash
for profile in deploy/helm/pipeline-atlas/profiles/*.yaml; do
  case "$profile" in *private-values*) continue;; esac
  helm template pipeline-atlas deploy/helm/pipeline-atlas \
    -n pipeline-atlas -f "$profile" >/dev/null || exit 1
done
helm lint deploy/helm/pipeline-atlas
```

## Provider verification

Use mocked HTTP fixtures for normal development. For an authorized read-only
enterprise check, set credentials only in the shell or a cluster Secret:

```bash
export DELIVERY_PROVIDERS=gitlab
export GITLAB_BASE_URL=https://gitlab.example.com
export GITLAB_TOKEN='read-only-token'
export API_READ_ONLY=true
npm start
```

Verify these endpoints without exposing response bodies containing credentials:

```bash
curl -fsS http://localhost:8080/api/config
curl -fsS http://localhost:8080/api/providers/status
curl -fsS 'http://localhost:8080/api/latest-pipelines?page=1&limit=100'
curl -fsS 'http://localhost:8080/api/pipelines?page=1&limit=100'
```

The latest pipeline request is independent of `GITLAB_PIPELINE_HISTORY_DAYS`.
Historical pipeline requests remain bounded by that setting.

## UI acceptance checks

- Risk Alerts shows a numeric zero when no high-risk records exist, never a blank.
- Median Cycle shows a formatted duration when completed records have durations,
  otherwise `N/A`.
- Provider status distinguishes demo mode, live synchronization, and partial
  provider failure.
- Pipeline, Latest, Projects, Schedules, Branches, Jobs, Artifacts, Favorites,
  and Risk Clusters navigation render independently.
- Read-only mode hides mutation controls and a 409 response restores any button.
- Browser polling uses resource APIs, not repeated bulk `/api/workspace` downloads.
- The UI remains usable at 650px and desktop widths.

## Logs and incident diagnosis

The server emits JSON logs to stdout. In Kubernetes/OpenShift:

```bash
oc logs deploy/pipeline-atlas -n pipeline-atlas
oc get pods -n pipeline-atlas
oc describe pod -n pipeline-atlas -l app.kubernetes.io/name=pipeline-atlas
```

Useful events include `server_started`, `workspace_refresh_start`,
`gitlab_projects_discovered`, `gitlab_partial_failure`, `gitlab_sync_complete`,
and `workspace_request_failed`. Logs must never include tokens, cookies, or raw
HTML login pages.

## Release procedure

1. Bump the application and chart version together.
2. Update image references in `Chart.yaml`, values, README files, and profiles.
3. Run tests, syntax checks, all Helm renders, and both production/debug builds.
4. Scan both images with Trivy and Grype; generate Syft SBOMs.
5. Push both image tags to Docker Hub.
6. Package and push the OCI chart.
7. Pull the published chart and confirm the packaged README is present.
8. Commit source changes and push only the intended branch.

Rollback uses the previous immutable chart and image version:

```bash
helm rollback pipeline-atlas <REVISION> -n pipeline-atlas
# or explicitly redeploy a known-good chart version:
helm upgrade --install pipeline-atlas \
  oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version <KNOWN_GOOD_VERSION> -n pipeline-atlas \
  -f pipeline-atlas-values.yaml
```

