# Pipeline Atlas Kubernetes deployment

The Helm chart in `deploy/helm/pipeline-atlas` targets Kubernetes 1.25+, kind,
EKS, Rancher, k3s, OpenShift, and Istio-enabled clusters. The chart version is
`0.0.17` (application, chart, and image version); the same image and restricted security contract are used across the
profiles.

## Install a profile

```sh
helm upgrade --install pipeline-atlas deploy/helm/pipeline-atlas \
  --namespace pipeline-atlas --create-namespace \
  -f deploy/helm/pipeline-atlas/profiles/kubernetes.yaml
```

Use `profiles/openshift.yaml`, `profiles/rancher.yaml`, `profiles/eks.yaml`,
`profiles/kind.yaml`, or `profiles/k3s.yaml` for those platforms. The
`profiles/istio.yaml` profile creates an Istio VirtualService at `/pipeline-atlas`
and sets the same application base path so browser assets and API requests
follow the prefix.

## OCI chart

```sh
helm upgrade --install pipeline-atlas \
  oci://docker.io/mohankrishna999/pipeline-atlas-helm \
  --version 0.0.17 \
  --namespace pipeline-atlas --create-namespace
```

## OpenShift

The chart emits a native Route when the OpenShift profile is selected. It does
not create a custom SCC. The deployment leaves `runAsUser` unset, uses no
privileged capabilities, and is compatible with the namespace's restricted-v2
SCC. If the cluster requires an explicit service-account grant, an administrator
can use `oc adm policy add-scc-to-user` for the rendered account.

## Credentials and security

Provide provider credentials with `envFrom` from a Kubernetes Secret. Set
`DELIVERY_PROVIDERS` and the matching provider variables. The pod runs without
privilege escalation, drops Linux capabilities, uses RuntimeDefault seccomp, and
has a read-only root filesystem. The application does not write to disk or need
a Kubernetes API token.
