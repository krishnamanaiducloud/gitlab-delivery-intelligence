# Kubernetes deployment

The Helm chart in `deploy/helm/delivery-observatory` is designed for Kubernetes
1.25+, kind, EKS, and OpenShift.

## Install

```sh
helm upgrade --install gitlab-lens \
  deploy/helm/delivery-observatory \
  --namespace gitlab-lens \
  --create-namespace
```

The same chart is available as an OCI artifact:

```sh
helm upgrade --install gitlab-lens \
  oci://docker.io/mohankrishna999/gitlab-lens-helm \
  --version 0.4.0 \
  --namespace gitlab-lens \
  --create-namespace
```

The chart defaults to the production image. Select a debug image explicitly for
development-only troubleshooting:

```sh
helm upgrade --install gitlab-lens \
  deploy/helm/delivery-observatory \
  --set image.repository=docker.io/mohankrishna999/gitlab-lens \
  --set image.tag=0.4.0-debug \
  --set image.digest=""
```

OpenShift can expose the service through a Route:

```sh
helm upgrade --install gitlab-lens deploy/helm/delivery-observatory \
  --set route.enabled=true
```

The pod does not request a fixed UID, so OpenShift can inject its namespace UID.
Provider credentials should be supplied with `envFrom` from a Kubernetes Secret.
Set `DELIVERY_PROVIDERS=gitlab,github,jenkins` and provide the corresponding
`GITLAB_*`, `GITHUB_*`, and `JENKINS_*` variables. The service aggregates all
configured providers in one workspace.
It runs without privilege escalation, drops Linux capabilities, uses the default
seccomp profile, and has a read-only root filesystem. The application does not
write to disk or require a Kubernetes API token.
