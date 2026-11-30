# Kubernetes deployment

The Helm chart in `deploy/helm/delivery-observatory` is designed for Kubernetes
1.25+, kind, EKS, and OpenShift.

## Install

```sh
helm upgrade --install delivery-observatory \
  deploy/helm/delivery-observatory \
  --namespace delivery-observatory \
  --create-namespace
```

The same chart is available as an OCI artifact:

```sh
helm upgrade --install delivery-observatory \
  oci://docker.io/mohankrishna999/delivery-observatory \
  --version 0.1.1 \
  --namespace delivery-observatory \
  --create-namespace
```

The chart defaults to the production image. Select a debug image explicitly for
development-only troubleshooting:

```sh
helm upgrade --install delivery-observatory \
  deploy/helm/delivery-observatory \
  --set image.repository=docker.io/mohankrishna999/gitlab-delivery-intelligence-debug \
  --set image.tag=0.1.4-debug
```

OpenShift can expose the service through a Route:

```sh
helm upgrade --install delivery-observatory deploy/helm/delivery-observatory \
  --set route.enabled=true
```

The pod does not request a fixed UID, so OpenShift can inject its namespace UID.
It runs without privilege escalation, drops Linux capabilities, uses the default
seccomp profile, and has a read-only root filesystem. The application does not
write to disk or require a Kubernetes API token.
