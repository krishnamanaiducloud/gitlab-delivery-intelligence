# Pipeline Atlas

Pipeline Atlas is a simple, independent delivery workspace for GitLab CI, GitHub Actions, Jenkins, and any CI/CD pipeline system. It brings pipelines, schedules, projects, branches, jobs, artifacts, and explainable delivery risk into one view.

The application runs in demo mode without credentials and switches to provider mode when one or more provider credentials are configured. All configured providers are aggregated into one workspace.

The GitLab adapter includes the full dashboard feature set: group and subgroup
selection, project allow/deny lists, latest-pipeline and historical-pipeline views,
status/project/group/branch/trigger/topic/failed-job filters, CSV export, favorites,
pinned pipelines, GitLab links, job status and artifact downloads, scheduled
pipelines, start/retry/cancel actions, server-side caching, read-only controls,
custom base paths, and Prometheus metrics.

## What is different

- Decision-first model: the product explains whether a change should proceed, not only whether a job is green.
- Explainable scoring: every risk score includes the contributing signals and recommended control.
- Failure clustering: repeated failure signatures are grouped so teams can fix systemic issues rather than retry individual pipelines.
- Security-aware controls: critical and high vulnerability signals participate in promotion risk.
- Event boundary: built-in adapters and canonical webhooks feed the same normalized workspace.

Compared with a conventional GitLab CI dashboard, this product is decision-first. A
pipeline list answers “what is running?”; Delivery Observatory also answers “should
this change proceed, why is it risky, and which failure pattern should we fix once?”
It is an independent implementation with a separate domain model, API, UI, and
security-control vocabulary.

## Run locally

Requires Node.js 24 or newer.

```sh
npm test
npm run check
npm start
```

Open <http://localhost:8080>.

## Connect providers

Without configuration, Pipeline Atlas uses safe demo data. To connect a GitLab group,
provide the API URL, a read-capable personal/project token, and the group ID:

```sh
GITLAB_BASE_URL=https://gitlab.example.com \
GITLAB_TOKEN=glpat-... \
GITLAB_GROUP_ID=12345 \
npm start
```

To aggregate GitHub Actions and Jenkins as well, configure them in the same process:

```sh
DELIVERY_PROVIDERS=gitlab,github,jenkins \
GITHUB_TOKEN=ghp-... GITHUB_OWNER=acme GITHUB_REPOS=acme/api,acme/web \
JENKINS_BASE_URL=https://jenkins.example.com \
JENKINS_USER=delivery-reader JENKINS_TOKEN=... JENKINS_JOBS=folder/api,web \
npm start
```

GitHub can use `GITHUB_ORG` instead of `GITHUB_OWNER`; Jenkins discovers top-level jobs when `JENKINS_JOBS` is omitted. Tokens are used server-side only and are never returned by `/api/config` or the UI. The adapters normalize each provider's pipelines, schedules/workflows, projects, branches, jobs, artifacts, and supported actions into one workspace.

### Any other CI/CD system

Because CI/CD vendors do not share one API, Pipeline Atlas also exposes a canonical
ingestion endpoint for every other system: CircleCI, Azure DevOps, Bitbucket,
Buildkite, TeamCity, Drone, Tekton, Argo Workflows, or an internal pipeline engine
can publish the same event shape.

```sh
curl -X POST http://localhost:8080/api/ingest/circleci \
  -H 'content-type: application/json' \
  -H 'x-delivery-secret: change-me' \
  -d '{
    "pipeline": {
      "id": "901",
      "project": "checkout",
      "branch": "main",
      "status": "success",
      "durationSec": 180,
      "commit": "abcdef123456"
    },
    "jobs": [{"id":"test-1","name":"test","status":"success"}],
    "artifacts": []
  }'
```

Set `DELIVERY_INGEST_SECRET` to require the header. Events are normalized into the
same pipeline, project, branch, job, and artifact model as the built-in adapters.
Use an `Idempotency-Key` header or `eventId` field for replay-safe delivery; keys
are retained for 24 hours and duplicate deliveries are acknowledged without
creating a second record. The default store is bounded in-memory ingestion; use a
queue or database in a multi-replica production deployment for durable event history.

## Run with Docker

```sh
docker build -t pipeline-atlas:dev .
docker run --rm -p 8080:8080 pipeline-atlas:dev
```

The production image uses the tested, non-root Distroless Node 24 runtime. It contains
no shell, package manager, or npm tree; the application itself has no runtime npm
dependencies. The Dockerfile is intentionally pinned to the exact runtime digest used
for the release build.

## Container flavors

The repository provides two explicit image contracts:

- `Dockerfile` builds the production image. It uses a pinned, non-root Chainguard
  Wolfi Node runtime with no shell or package manager.
- `Dockerfile.debug` builds the debug image. It uses the matching Chainguard
  `latest-dev` runtime, retains a non-root user, and provides a shell and diagnostic
  utilities for `kubectl exec`/`oc rsh` troubleshooting.

Published images:

```text
docker.io/mohankrishna999/pipeline-atlas:0.0.1
docker.io/mohankrishna999/pipeline-atlas:0.0.1-debug
```

Both variants were tested with Trivy (zero findings) and Grype with `--only-fixed`
(no fixable findings). Syft SBOMs were generated for both builds.

## Helm chart

The chart supports kind, EKS, upstream Kubernetes, and OpenShift. It defaults to a
non-root, read-only deployment and has an opt-in OpenShift Route:

```sh
helm upgrade --install pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.1 \
  --namespace pipeline-atlas \
  --create-namespace
```

For a local checkout, use `deploy/helm/pipeline-atlas`. Choose a cluster overlay
from `deploy/helm/pipeline-atlas/profiles`: OpenShift, Rancher, EKS, kind, k3s,
standard Kubernetes, or Istio path routing. OpenShift uses a native Route and
does not install a custom SCC; the pod leaves UID assignment to `restricted-v2`.
The Istio profile sets `BASE_PATH=/pipeline-atlas` and creates a VirtualService
with a matching dynamic prefix so static assets and API calls work below that
path.

Artifact Hub catalogs Helm repositories and OCI charts; it is not the chart storage
registry. The chart is published to the Docker Hub OCI endpoint above and can be
added to Artifact Hub as an OCI Helm repository.

## Enterprise deployment boundary

The application is intentionally stateless and non-enterprise by default. Durable
queues/event stores, OIDC, tenant isolation, RBAC, and append-only audit storage
should be selected and deployed by the consuming organization.

See [the architecture note](docs/architecture.md) for the design boundary and independence record.
