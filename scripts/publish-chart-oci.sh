#!/bin/sh
set -eu

chart_package=${1:?usage: publish-chart-oci.sh CHART_PACKAGE [OCI_REPOSITORY]}
oci_repository=${2:-oci://docker.io/mohankrishna999}
docker_config=${DOCKER_CONFIG:-/root/.docker}/config.json

if [ ! -f "$docker_config" ]; then
  echo "Docker authentication file not found: $docker_config" >&2
  exit 1
fi

# Reuse the already-authenticated Docker credential without printing it.
auth=$(jq -r '.auths | to_entries[] | select(.key | contains("docker.io")) | .value.auth // empty' "$docker_config" | head -n 1)
if [ -z "$auth" ]; then
  echo "No Docker Hub auth token found in $docker_config" >&2
  exit 1
fi

decoded=$(printf '%s' "$auth" | base64 -d)
username=${decoded%%:*}
password=${decoded#*:}
printf '%s' "$password" | helm registry login registry-1.docker.io --username "$username" --password-stdin
helm push "$chart_package" "$oci_repository"
