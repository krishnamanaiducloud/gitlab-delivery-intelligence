# Pipeline Atlas

Pipeline Atlas is a simple, independent delivery workspace for GitLab CI, GitHub Actions, Jenkins, and any CI/CD pipeline system. It brings pipelines, schedules, projects, branches, jobs, artifacts, and explainable delivery risk into one view.

The application runs in demo mode without credentials and switches to provider mode when one or more provider credentials are configured. All configured providers are aggregated into one workspace. The UI has no personal name or hard-coded user identity; it renders the release version from the server.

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

The reusable engineering and release procedure is in
[runbooks/PIPELINE_ATLAS_ENGINEERING.md](runbooks/PIPELINE_ATLAS_ENGINEERING.md).
It is written for Codex, Claude Code, and human contributors.

### Provider data troubleshooting

In provider mode, the browser loads compact resource APIs instead of repeatedly
downloading the legacy bulk workspace. The main endpoints are `/api/summary`,
`/api/providers/status`, `/api/latest-pipelines`, `/api/pipelines`,
`/api/projects`, `/api/groups`, `/api/schedules`, `/api/branches`, `/api/jobs`,
and `/api/artifacts`. List endpoints accept `page` and `limit` (maximum 100).
`/api/workspace` remains available for compatibility but is not used by the UI.

GitLab latest-pipeline discovery is independent of `GITLAB_PIPELINE_HISTORY_DAYS`:
an old latest pipeline remains visible while the historical list stays bounded.
`GITLAB_BASE_URL` may include or omit `/api/v4`; both forms are normalized.
HTML login pages, redirects, invalid JSON, authentication failures, rate limits,
and upstream failures are reported as sanitized provider errors rather than as a
successful empty dataset.

The container writes JSON logs to stdout. Check synchronization and partial
provider failures with:

```sh
oc logs deploy/pipeline-atlas -n pipeline-atlas
# Look for: server_started, workspace_refresh_start,
# gitlab_projects_discovered, gitlab_partial_failure, gitlab_sync_complete
```

Provider credentials are never included in these logs. A healthy application
process and a healthy provider connection are reported separately in the UI and
`/api/providers/status`.

## Connect providers

Without configuration, Pipeline Atlas uses safe demo data. To connect GitLab, provide
the API URL and a read-capable personal/project token:

```sh
GITLAB_BASE_URL=https://gitlab.example.com \
GITLAB_TOKEN=glpat-... \
npm start
```

`GITLAB_GROUP_ID` or `GITLAB_GROUP_IDS` is optional. When omitted, Pipeline Atlas
discovers the top-level groups visible to the token, matching the original GitLab CI
Dashboard behavior. Use the group variables to restrict discovery.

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
creating a second record. Send a new event ID when updating a run or its
deployment outcomes. Include `pipeline.updatedAt` in timestamped updates so
older events can be discarded. Each accepted update replaces the run record.
The default store is bounded and in memory. Durable event history across replicas
requires a shared ingestion store.

### Dashboard metrics and filtering

The headline cards summarize the synchronized workspace, including records on
later pages and subject to each provider's history and collection limits. Click
a card to see its matching records. Search, filters, and sorting apply before the
server paginates the results. Each click on **Load 100 more** adds up to 100
matching rows. **Refresh** starts a new snapshot with the current filters.
The server retains up to three recent pipeline snapshots per replica. If a
snapshot is unavailable during paging, refresh to continue from the latest data.

- **CI success rate** is successful runs divided by successful plus failed runs.
  **CI failure rate** uses failed runs over the same denominator. The cards show
  both counts and display `N/A` when there are no pass/fail outcomes. Canceled,
  skipped, neutral, unstable, in-progress, and unknown outcomes are excluded.
- **Production change failure** is production deployments requiring immediate
  remediation divided by recorded production deployments. It displays `N/A`
  until the deployment outcomes are available. The drill-down shows the
  associated pipeline runs and individual deployment evidence in **Details**.
- **Policy blocks** counts runs that trigger Atlas policy. The decision trace
  shows which rules triggered. Enforcing those decisions in CI/CD requires wiring
  the Atlas policy decision into the deployment gate.

To report deployment outcomes from a release or incident system, include this
field in the canonical `pipeline` object. Reuse each deployment ID for updates.
Set `failed` to `true` for a rollout requiring immediate remediation or to
`false` for a confirmed healthy rollout. Omit it while the outcome is pending.

```json
{
  "productionDeployments": [
    { "id": "prod-release-901", "deployedAt": "2026-12-01T16:20:00Z", "failed": true }
  ]
}
```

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
docker.io/mohankrishna999/pipeline-atlas:0.0.18
docker.io/mohankrishna999/pipeline-atlas:0.0.18-debug
```

Both variants were tested with Trivy (zero findings) and Grype with `--only-fixed`
(no fixable findings). Syft SBOMs were generated for both builds.

## Kubernetes YAML, Secrets, and provider configuration

The Helm chart is the source of truth for Kubernetes YAML. You do not need to
maintain a second copy of Deployment, Service, Route, Ingress, or VirtualService
manifests. Render the exact YAML for manual review or `kubectl`/`oc` application:

```sh
helm template pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
  --namespace pipeline-atlas \
  -f deploy/helm/pipeline-atlas/profiles/kubernetes.yaml \
  > pipeline-atlas-rendered.yaml

kubectl apply -f pipeline-atlas-rendered.yaml
# OpenShift can use the same rendered YAML:
oc apply -f pipeline-atlas-rendered.yaml
```

Create the provider Secret separately and do not commit real tokens. The chart
also includes an opt-in `templates/secret.yaml`; use it only with a private
values file when the Secret should be managed by Helm:

```yaml
secret:
  create: true
  name: pipeline-atlas-providers
  stringData:
    GITLAB_BASE_URL: https://gitlab.example.com
    GITLAB_TOKEN: replace-with-a-read-api-token
    GITLAB_GROUP_ID: "12345"
```

When `secret.create` is true, the Secret is automatically loaded into the
Deployment. For production, prefer a separately managed Secret and set
`secret.existingSecret` instead. Never commit real tokens.

Example separately managed Secret:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: pipeline-atlas-providers
  namespace: pipeline-atlas
type: Opaque
stringData:
  GITLAB_BASE_URL: https://gitlab.example.com
  GITLAB_TOKEN: replace-with-a-read-api-token
  GITLAB_GROUP_ID: "12345"
```

Reference that Secret through a small private values file, for example
`pipeline-atlas-private-values.yaml`:

```yaml
secret:
  existingSecret: pipeline-atlas-providers
```

Install a profile and the private values together:

```sh
helm upgrade --install pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/kubernetes.yaml \
  -f pipeline-atlas-private-values.yaml
```

### GitLab CI

Use `GITLAB_BASE_URL` and either `GITLAB_TOKEN` (preferred) or the compatible
legacy name `GITLAB_API_TOKEN`. `GITLAB_GROUP_ID` or `GITLAB_GROUP_IDS` can
restrict discovery to specific groups; when omitted, accessible top-level groups
are discovered. Optional filters include
`GITLAB_GROUP_INCLUDE_SUBGROUPS`, `GITLAB_GROUP_ONLY_TOP_LEVEL`,
`GITLAB_GROUP_ONLY_IDS`, `GITLAB_GROUP_SKIP_IDS`, `GITLAB_PROJECT_SKIP_IDS`,
and `GITLAB_PIPELINE_HISTORY_DAYS`. The dashboard initially loads the first 100
pipelines and loads additional pages on demand, so a 301-pipeline workspace does
not block the UI on a 301-row browser payload. To protect memory in large GitLab
installations, the adapter also supports `GITLAB_MAX_PROJECTS` (default 200),
`GITLAB_MAX_PIPELINES_PER_PROJECT` (500), `GITLAB_MAX_JOBS_PER_PROJECT` (500),
`GITLAB_MAX_BRANCHES_PER_PROJECT` (500), `GITLAB_MAX_SCHEDULES_PER_PROJECT` (100),
`GITLAB_REQUEST_CONCURRENCY` (12), and `GITLAB_REQUEST_TIMEOUT_MS` (30000).
Concurrency can be lowered when GitLab rate limits are tight. Expired provider
cache refreshes run in the background while the last good workspace remains
available to users.

The old GitLab dashboard's `GITLAB_API_TOKEN` and `GITLAB_BASE_URL` can therefore
be reused without renaming the Secret keys. `private-token` is the HTTP header
Pipeline Atlas sends internally; it is not a separate Kubernetes value name.

### GitHub Actions

Set `DELIVERY_PROVIDERS=github`, `GITHUB_TOKEN`, and one of `GITHUB_OWNER` or
`GITHUB_ORG`. Use `GITHUB_REPOS=owner/repository,owner/another-repository` to
limit discovery. GitHub Enterprise can set `GITHUB_BASE_URL`.

### Jenkins

Set `DELIVERY_PROVIDERS=jenkins`, `JENKINS_BASE_URL`, `JENKINS_USER`, and
`JENKINS_TOKEN`. Optionally set `JENKINS_JOBS=folder/api,web`; when omitted,
top-level Jenkins jobs are discovered.

### Other CI/CD systems

Systems without a native adapter—such as CircleCI, Azure DevOps, Bitbucket,
Buildkite, TeamCity, Drone, Tekton, or Argo Workflows—send normalized events to
`POST /api/ingest/<provider>` or `/api/webhooks/<provider>`. Set
`DELIVERY_INGEST_SECRET` and send it as `x-delivery-secret` or a Bearer token.
Use `Idempotency-Key` or `eventId` for replay-safe delivery. These generic
providers support ingestion and dashboard analytics; provider-specific read/write
actions require a native adapter.

### Multiple providers

Put all provider variables in the same Secret and set
`DELIVERY_PROVIDERS=gitlab,github,jenkins`. Pipeline Atlas aggregates the
configured workspaces into one dashboard. Keep `API_READ_ONLY=true` unless a
write-capable token and pipeline actions are explicitly required.

## Pulling and updating chart values

View the defaults from the published OCI chart:

```sh
helm show values \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18
```

Download the chart, templates, and profile files locally:

```sh
helm pull oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 --untar --untardir ./vendor
```

Inspect values and rendered manifests from an installed release:

```sh
helm get values pipeline-atlas -n pipeline-atlas -o yaml > installed-values.yaml
helm get values pipeline-atlas -n pipeline-atlas --all -o yaml > computed-values.yaml
helm get manifest pipeline-atlas -n pipeline-atlas > installed-manifest.yaml
```

Keep cluster settings in profile/private override files and upgrade by layering
them over the chart defaults:

```sh
helm upgrade pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
  --namespace pipeline-atlas \
  -f deploy/helm/pipeline-atlas/profiles/openshift.yaml \
  -f pipeline-atlas-private-values.yaml
```

The available cluster overlays are in
`deploy/helm/pipeline-atlas/profiles/`: `kubernetes`, `openshift`, `rancher`, `eks`,
kind, k3s, and Istio. The Istio overlay sets `BASE_PATH=/pipeline-atlas` and
creates the matching path-based VirtualService.

## Helm chart

The chart supports kind, EKS, upstream Kubernetes, and OpenShift. It defaults to a
non-root, read-only deployment and has an opt-in OpenShift Route:

```sh
helm upgrade --install pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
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

### Simplest OpenShift deployment

Copy `deploy/helm/pipeline-atlas/profiles/openshift-simple.yaml` to a private
values file and change only `route.host` and the `secret.stringData` values. The
namespace is the only deployment argument you need to provide:

```sh
cp deploy/helm/pipeline-atlas/profiles/openshift-simple.yaml pipeline-atlas-values.yaml
# Edit route.host and secret.stringData in pipeline-atlas-values.yaml.

helm upgrade --install pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f pipeline-atlas-values.yaml
```

The chart creates the Service, Deployment, ServiceAccount, provider Secret,
PodDisruptionBudget, and OpenShift Route automatically. Do not commit the
private values file because it contains the GitLab token.

### SSO and the dynamic greeting

Set `sso.enabled: true` and `sso.required: true` to protect the dashboard and
API. The chart supports both authentication methods at the same time:

- OpenShift OAuth uses the chart ServiceAccount as the OAuth client and the
  Route annotation creates the callback registration.
- Generic OIDC works with Entra ID, Okta, Keycloak, or another OIDC broker.

OpenShift profiles use both methods. Standard Kubernetes, EKS, Rancher, kind,
k3s, and Istio profiles use generic OIDC because OpenShift OAuth is not
available on those platforms. The application and session model are otherwise
identical across all Kubernetes distributions.

The login page displays both choices. The chart automatically creates a random,
retained signing Secret for `SSO_SESSION_SECRET` on the first install and reuses
it on upgrades. To manage that Secret externally, set
`sso.sessionSecret.existingSecret`. The callback is
`https://YOUR_HOST/oauth/callback` (or the same path below the configured
`basePath`). Only the OIDC client secret must be supplied when generic OIDC is
enabled. A minimal configuration is:

```yaml
sso:
  enabled: true
  required: true
  providers: [openshift, oidc]
  publicOrigin: https://pipeline-atlas.apps.example.com
  oidc:
    issuer: https://sso.example.com/realms/platform
    clientId: pipeline-atlas
secret:
  create: true
  stringData:
    SSO_OIDC_CLIENT_SECRET: replace-with-your-oidc-secret
```

After sign-in, the heading is generated from the authenticated username (or
numeric identity), for example `Good morning, 10427`; anonymous access never
gets a hard-coded personal greeting. Sessions are encrypted, HttpOnly cookies,
and the server does not store provider tokens for generic OIDC sessions.

### Cluster profile installations

For every profile except the OpenShift shortcut, copy
`profiles/private-values.example.yaml` to `pipeline-atlas-private-values.yaml`,
change the relevant host and provider Secret values, then use the matching
cluster profile. The namespace is supplied with `--namespace`.

```sh
# Standard Kubernetes / Rancher / EKS / k3s
helm upgrade --install pipeline-atlas \
oci://docker.io/mohankrishna999/pipeline-atlas-helm --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/kubernetes.yaml \
  -f pipeline-atlas-private-values.yaml

# OpenShift native Route
helm upgrade --install pipeline-atlas \
oci://docker.io/mohankrishna999/pipeline-atlas-helm --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/openshift-simple.yaml

# kind: keep the default ClusterIP and use port-forward
helm upgrade --install pipeline-atlas \
oci://docker.io/mohankrishna999/pipeline-atlas-helm --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/kind.yaml \
  -f pipeline-atlas-private-values.yaml

# Istio path routing at /pipeline-atlas
helm upgrade --install pipeline-atlas \
oci://docker.io/mohankrishna999/pipeline-atlas-helm --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/istio.yaml \
  -f pipeline-atlas-private-values.yaml
```

Create the common private values file first:

```sh
cp deploy/helm/pipeline-atlas/profiles/private-values.example.yaml \
  pipeline-atlas-private-values.yaml
# Edit only the relevant host and secret.stringData values.
```

For standard Kubernetes, Rancher, EKS, and k3s, set the host under
`ingress.hosts[0].host` in the private values file. For OpenShift, set
`route.host`. For Istio, set `istio.virtualService.hosts` and its gateway.

Artifact Hub catalogs Helm repositories and OCI charts; it is not the chart storage
registry. The chart is published to the Docker Hub OCI endpoint above and can be
added to Artifact Hub as an OCI Helm repository.

### Helm add versus OCI install

This chart is stored as an OCI artifact, so the normal `helm repo add` command is
not used for Docker Hub. Authenticate to Docker Hub's registry and install the
OCI chart directly:

```sh
helm registry login registry-1.docker.io -u mohankrishna999
helm show values oci://docker.io/mohankrishna999/pipeline-atlas-helm --version 0.0.18
helm upgrade --install pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/istio.yaml
```

`helm repo add` is appropriate only after publishing the chart to a conventional
HTTP chart repository that contains an `index.yaml`. Artifact Hub catalogs the
OCI chart but does not replace the OCI registry and does not change the install
command.

### Artifact Hub repository metadata

The repository metadata is stored in
`docs/metadata/artifacthub-repo.yml`. It contains the separate Pipeline Atlas
Artifact Hub repository ID. For an OCI Helm repository,
`artifacthub-repo.yml` is published as a separate artifact with the special tag
`artifacthub.io`; it is not added to the `.tgz` chart package.

After authenticating to Docker Hub, publish it with ORAS:

```sh
oras push registry-1.docker.io/mohankrishna999/pipeline-atlas-helm:artifacthub.io \
  --config /dev/null:application/vnd.cncf.artifacthub.config.v1+yaml \
  docs/metadata/artifacthub-repo.yml:application/vnd.cncf.artifacthub.repository-metadata.layer.v1.yaml
```

Artifact Hub will read the metadata on its next repository processing cycle.

The chart is available from the registered OCI path as well:

```sh
helm upgrade --install pipeline-atlas \
  oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.18 \
  --namespace pipeline-atlas --create-namespace
```

### Non-root and OpenShift random UID

The production and debug images run without root privileges. The chart sets
`runAsNonRoot: true`, `seccompProfile.type: RuntimeDefault`,
`allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, and drops all
Linux capabilities. It intentionally does not set `runAsUser`, `runAsGroup`, or
`fsGroup`; OpenShift's `restricted-v2` SCC can inject its namespace-specific
random UID. The application image is read-only and does not require a writable
volume, so no UID fix-up initContainer is needed.

The chart does not create a custom SCC. Normally the namespace's existing
`restricted-v2` SCC is sufficient. If a cluster administrator requires an
explicit binding, grant the rendered ServiceAccount only the restricted SCC:

```sh
oc adm policy add-scc-to-user restricted-v2 \
  -z pipeline-atlas-pipeline-atlas -n pipeline-atlas
```

Use `oc -n pipeline-atlas get serviceaccount` when a different Helm release name
is used. The probes are HTTP probes, so they work with the shell-less production
image.

### Favicon

The application includes a lightweight vector favicon at `public/favicon.svg` and
links it with a relative URL. It works at the root route and behind the Istio
`/pipeline-atlas` base path; a binary `.img` file is not required.

## Enterprise deployment boundary

The application is intentionally stateless and non-enterprise by default. Durable
queues/event stores, OIDC, tenant isolation, RBAC, and append-only audit storage
should be selected and deployed by the consuming organization.

See [the architecture note](docs/architecture.md) for the design boundary and independence record.
