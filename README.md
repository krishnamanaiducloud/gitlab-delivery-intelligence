# Delivery Observatory

Delivery Observatory is an event-aware delivery intelligence platform for GitLab teams. It turns pipeline activity into explainable risk signals, repeat-failure clusters, and promotion recommendations.

This repository is a new implementation with its own domain model and UI. The first release is a deliberately small, credential-free vertical slice that can be demonstrated locally and extended with a GitLab event adapter.

## What is different

- Decision-first model: the product explains whether a change should proceed, not only whether a job is green.
- Explainable scoring: every risk score includes the contributing signals and recommended control.
- Failure clustering: repeated failure signatures are grouped so teams can fix systemic issues rather than retry individual pipelines.
- Security-aware controls: critical and high vulnerability signals participate in promotion risk.
- Event boundary: the current simulator uses the same API boundary planned for GitLab webhooks.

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

## Run with Docker

```sh
docker build -t delivery-observatory:dev .
docker run --rm -p 8080:8080 delivery-observatory:dev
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
docker.io/mohankrishna999/gitlab-delivery-intelligence:0.1.4
docker.io/mohankrishna999/gitlab-delivery-intelligence:0.1.4-debug
```

Both variants were tested with Trivy (zero findings) and Grype with `--only-fixed`
(no fixable findings). Syft SBOMs were generated for both builds.

## Helm chart

The chart supports kind, EKS, upstream Kubernetes, and OpenShift. It defaults to a
non-root, read-only deployment and has an opt-in OpenShift Route:

```sh
helm upgrade --install delivery-observatory \
  oci://docker.io/mohankrishna999/delivery-observatory \
  --version 0.1.1 \
  --namespace delivery-observatory \
  --create-namespace
```

For a local checkout, use `deploy/helm/delivery-observatory`. Use
`--set route.enabled=true` on OpenShift or `--set ingress.enabled=true` with an
Ingress controller on Kubernetes/EKS.

Artifact Hub catalogs Helm repositories and OCI charts; it is not the chart storage
registry. The chart is published to the Docker Hub OCI endpoint above and can be
added to Artifact Hub as an OCI Helm repository.

## Roadmap

1. Add signed GitLab webhook ingestion and idempotent event storage.
2. Add repository/project ownership mapping and OIDC/RBAC.
3. Add DORA metrics, change-failure correlation, and deployment timelines.
4. Add SBOM/CVE evidence and policy-as-code promotion gates.
5. Add benchmark fixtures and a reproducible comparison of event-driven versus polling ingestion.

See [the architecture note](docs/architecture.md) for the design boundary and independence record.
