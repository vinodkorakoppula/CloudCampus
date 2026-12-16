#!/usr/bin/env bash
# Stage 4 Post-Step Validation Helper (run after control plane, add-ons, each node roll, and completion).
# Usage:
#   EXPECTED_VERSION=1.37 ALB_URL=http://<ALB_HOST> ./scripts/stage4/verify-upgrade-step.sh
set -euo pipefail

NAMESPACE="${NAMESPACE:-educloud}"
EXPECTED_VERSION="${EXPECTED_VERSION:-1.37}"
ALB_URL="${ALB_URL:-}"

echo "=== Cluster & Node Versions ==="
kubectl version --output=yaml | grep -E 'gitVersion:|major:|minor:' || true
kubectl get nodes -o wide --label-columns=topology.kubernetes.io/zone

NOT_READY=$(kubectl get nodes --no-headers | awk '$2 != "Ready" {print $1}')
if [[ -n "$NOT_READY" ]]; then
  echo "WARNING: Non-Ready nodes present: ${NOT_READY}"
fi

echo "=== System Pods (kube-system) ==="
kubectl -n kube-system get pods -o wide

echo "=== EduCloud Workloads, PDBs & Recent Events ==="
kubectl -n "$NAMESPACE" get deployments,pods,pdb,pvc -o wide
kubectl -n "$NAMESPACE" get events --sort-by='.lastTimestamp' | tail -n 15

if [[ -n "$ALB_URL" ]]; then
  echo "=== Smoke & E2E Check against ${ALB_URL} ==="
  curl -fsS "${ALB_URL}/api/health/services"
  echo ""
fi
