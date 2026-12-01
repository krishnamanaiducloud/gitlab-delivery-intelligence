# Pipeline Atlas deployment profiles

The chart keeps cluster-specific behavior in values overlays. The application
image and its restricted security context remain the same across profiles. The
default production image is pinned to the published `0.0.1` manifest digest.

```sh
helm upgrade --install pipeline-atlas ./deploy/helm/pipeline-atlas \
  --namespace pipeline-atlas --create-namespace \
  -f ./deploy/helm/pipeline-atlas/profiles/kubernetes-values.yaml
```

Available overlays:

- `kubernetes-values.yaml` — standard Ingress.
- `openshift-values.yaml` — native OpenShift Route and restricted-v2-compatible pod settings.
- `rancher-values.yaml` — nginx Ingress.
- `eks-values.yaml` — AWS Load Balancer Controller Ingress.
- `kind-values.yaml` — internal ClusterIP and one replica for local clusters.
- `k3s-values.yaml` — Traefik Ingress.
- `istio-values.yaml` — Istio VirtualService with `/pipeline-atlas` path routing.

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
