# Pipeline Atlas Helm chart

Pipeline Atlas is a provider-neutral CI/CD dashboard for GitLab CI, GitHub
Actions, Jenkins, and normalized events from other pipeline systems.

Artifact Hub lists this OCI chart, while Docker Hub stores the chart package:

```text
Artifact Hub: https://artifacthub.io/packages/helm/pipeline-atlas-helm/pipeline-atlas-helm
Chart:        oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm
Version:      0.0.19
Image:        docker.io/mohankrishna999/pipeline-atlas:0.0.19
```

## Install from Artifact Hub / OCI

Authenticate to Docker Hub, then install the chart. Artifact Hub is a catalog;
the OCI pull comes from Docker Hub.

```bash
helm registry login registry-1.docker.io -u mohankrishna999

helm upgrade --install pipeline-atlas \
  oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.19 \
  --namespace pipeline-atlas --create-namespace
```

The default install creates a non-root, read-only Deployment, Service,
ServiceAccount, and probes. It does not create an external route or ingress.

The UI uses compact resource APIs (`/api/summary`, `/api/latest-pipelines`,
`/api/pipelines`, `/api/projects`, `/api/groups`, `/api/schedules`,
`/api/branches`, `/api/jobs`, and `/api/artifacts`) and does not poll the legacy
bulk `/api/workspace` endpoint. Provider synchronization events and sanitized
partial failures are written to container stdout for `oc logs`/`kubectl logs`.

## OpenShift: namespace, host, and Secret only

Pull the chart profile files, copy the simple values template, and edit only the
Route host and provider Secret values:

```bash
helm pull oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.19 --untar

cp pipeline-atlas-helm/profiles/openshift-simple.yaml pipeline-atlas-values.yaml
# Edit route.host and secret.stringData in pipeline-atlas-values.yaml.

helm upgrade --install pipeline-atlas \
  oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.19 \
  --namespace pipeline-atlas --create-namespace \
  -f pipeline-atlas-values.yaml
```

The chart creates the OpenShift Route, Service, Deployment, ServiceAccount,
provider Secret, and PodDisruptionBudget. It leaves UID allocation to the
namespace `restricted-v2` SCC and does not create a custom SCC.

### SSO configuration across Kubernetes platforms

Set `sso.enabled: true` and `sso.required: true`. Keep both providers on
OpenShift to show both buttons; on standard Kubernetes, EKS, Rancher, kind,
k3s, and Istio use only `oidc` because OpenShift OAuth is not present:

```yaml
sso:
  enabled: true
  required: true
  providers: [oidc]
  publicOrigin: https://pipeline-atlas.apps.example.com
  oidc:
    issuer: https://sso.example.com/realms/platform
    clientId: pipeline-atlas
secret:
  create: true
  stringData:
    SSO_OIDC_CLIENT_SECRET: replace-with-the-oidc-secret
```

OIDC and OpenShift OAuth both use `/oauth/callback`. On OpenShift, the chart
registers the OAuth callback against the generated ServiceAccount and mounts
the projected service-account token only when OpenShift OAuth is enabled. The
dashboard greeting is generated from the signed-in username, including numeric
identities, and sessions use encrypted HttpOnly cookies. The chart generates and
retains the signing Secret automatically; set `sso.sessionSecret.existingSecret`
when the Secret is managed outside Helm.

Example Secret values:

```yaml
secret:
  create: true
  name: pipeline-atlas-providers
  stringData:
    GITLAB_BASE_URL: https://gitlab.example.com
    GITLAB_API_TOKEN: replace-with-a-read-capable-token
    GITLAB_GROUP_ID: "12345"
```

`GITLAB_GROUP_ID` is optional. If omitted, the chart discovers accessible
top-level GitLab groups. Use `GITLAB_TOKEN` instead of `GITLAB_API_TOKEN` if
preferred.

## Kubernetes, Rancher, EKS, k3s, kind, and Istio

Pull the chart to obtain the profile files:

```bash
helm pull oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.19 --untar
cp pipeline-atlas-helm/profiles/private-values.example.yaml \
  pipeline-atlas-private-values.yaml
# Edit the relevant host and secret.stringData values.
```

Use one profile with the same OCI command:

```bash
export CHART_REF=oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm

# Standard Kubernetes
helm upgrade --install pipeline-atlas "$CHART_REF" --version 0.0.19 \
  -n pipeline-atlas --create-namespace \
  -f pipeline-atlas-helm/profiles/kubernetes.yaml \
  -f pipeline-atlas-private-values.yaml

# Rancher, EKS, or k3s: replace the profile file accordingly.
# kind: use profiles/kind.yaml and port-forward the ClusterIP Service.
# Istio: use profiles/istio.yaml and set its hosts/gateway values.
```

Set `ingress.hosts[0].host` for an Ingress, `route.host` for OpenShift, and
`istio.virtualService.hosts` plus `gateways` for Istio. Never commit the private
values file because it contains provider credentials.

## Provider configuration

GitLab uses `GITLAB_BASE_URL` and `GITLAB_TOKEN` or the compatible
`GITLAB_API_TOKEN`. GitHub Actions uses `DELIVERY_PROVIDERS=github`,
`GITHUB_TOKEN`, and `GITHUB_OWNER` or `GITHUB_ORG`. Jenkins uses
`JENKINS_BASE_URL`, `JENKINS_USER`, and `JENKINS_TOKEN`.

Other systems can send normalized events to `/api/ingest/<provider>` using
`DELIVERY_INGEST_SECRET` and an idempotency key.

## Inspect values and verify

```bash
helm show values \
  oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.19

helm template pipeline-atlas \
  oci://registry-1.docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.19 -n pipeline-atlas \
  -f pipeline-atlas-private-values.yaml
```

The production and debug images are published as:

```text
docker.io/mohankrishna999/pipeline-atlas:0.0.19
docker.io/mohankrishna999/pipeline-atlas:0.0.19-debug
```

### Dashboard metrics

Pipeline Atlas calculates CI success and failure rates from runs with a
definitive pass or fail outcome. The dashboard displays both counts. Click a
metric card to see its records and use **Load 100 more** for the next page.
Production change failure requires explicit production deployment outcomes
from the [canonical ingestion API](https://github.com/krishnamanaiducloud/pipeline-atlas#dashboard-metrics-and-filtering).
Policy block details are available in the decision trace.
