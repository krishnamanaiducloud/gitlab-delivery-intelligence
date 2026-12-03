# Pipeline Atlas deployment profiles

The chart keeps cluster-specific behavior in values overlays. The application
image and its restricted security context remain the same across profiles. The
default production image is `0.0.17`. The current chart package is `0.0.17` and can
be pinned by digest after the release scan.

```sh
helm upgrade --install pipeline-atlas ./deploy/helm/pipeline-atlas \
  --namespace pipeline-atlas --create-namespace \
  -f ./deploy/helm/pipeline-atlas/profiles/kubernetes.yaml
```

Available overlays:

- `kubernetes.yaml` — standard Ingress.
- `openshift.yaml` — native OpenShift Route and restricted-v2-compatible pod settings.
- `rancher.yaml` — nginx Ingress.
- `eks.yaml` — AWS Load Balancer Controller Ingress.
- `kind.yaml` — internal ClusterIP and one replica for local clusters.
- `k3s.yaml` — Traefik Ingress.
- `istio.yaml` — Istio VirtualService with `/pipeline-atlas` path routing.

For the shortest OpenShift deployment, copy `openshift-simple.yaml` to a private
values file, edit its route host and GitLab Secret values, then install the OCI
chart with only `--namespace` and that values file.

OpenShift SCC is a cluster policy, not an application resource. This chart does
not create a custom or privileged SCC. The pod omits a fixed UID so the
namespace UID assigned by `restricted-v2` can be used. If a cluster requires an
explicit grant, an administrator may run:

```sh
oc adm policy add-scc-to-user restricted-v2 -z pipeline-atlas-pipeline-atlas -n pipeline-atlas
```

For a different release name, use the ServiceAccount rendered by Helm:

```sh
oc -n pipeline-atlas get serviceaccount
```
