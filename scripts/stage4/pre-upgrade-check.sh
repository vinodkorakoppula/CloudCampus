#!/usr/bin/env bash
# Stage 4 Pre-Upgrade Assessment for EduCloud EKS (1.36 -> 1.37).
# Performs read-only inspection against the live cluster and local Kustomize manifests.
# Usage:
#   AWS_REGION=us-east-2 CLUSTER_NAME=educloud-eks-lab TARGET_VERSION=1.37 ./scripts/stage4/pre-upgrade-check.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

AWS_REGION="${AWS_REGION:-us-east-2}"
CLUSTER_NAME="${CLUSTER_NAME:-educloud-eks-lab}"
NAMESPACE="${NAMESPACE:-educloud}"
TARGET_VERSION="${TARGET_VERSION:-1.37}"
REPORT_DIR="${REPORT_DIR:-$REPO_ROOT/reports/stage4-precheck}"

mkdir -p "$REPORT_DIR"

echo "=== 1. Check Kubernetes API deprecations in rendered manifests ==="
kubectl kustomize "$REPO_ROOT/k8s/overlays/eks" > "$REPORT_DIR/rendered-manifests.yaml"
if grep -nE 'apiVersion:\s*(policy/v1beta1|extensions/v1beta1|networking\.k8s\.io/v1beta1|autoscaling/v2beta)' "$REPORT_DIR/rendered-manifests.yaml"; then
  echo "ERROR: Deprecated Kubernetes APIs detected in manifests!" >&2
  exit 1
fi
echo "No deprecated beta APIs found in k8s/overlays/eks."

if command -v pluto >/dev/null 2>&1; then
  pluto detect-files -d "$REPO_ROOT/k8s/overlays/eks" --target-versions "k8s=v${TARGET_VERSION}.0" | tee "$REPORT_DIR/pluto.txt"
else
  echo "pluto CLI not installed; static apiVersion check passed."
fi

echo "=== 2. Record current EKS cluster, nodegroup, and add-ons ==="
aws eks describe-cluster \
  --region "$AWS_REGION" \
  --name "$CLUSTER_NAME" \
  --query 'cluster.{Name:name,Status:status,Version:version,PlatformVersion:platformVersion}' \
  --output table | tee "$REPORT_DIR/cluster.txt"

CURRENT_VERSION=$(aws eks describe-cluster --region "$AWS_REGION" --name "$CLUSTER_NAME" --query 'cluster.version' --output text)
echo "Current control plane version: ${CURRENT_VERSION} -> Target: ${TARGET_VERSION}"

# Verify single-minor-version increment
CURR_MINOR="${CURRENT_VERSION#1.}"
TARG_MINOR="${TARGET_VERSION#1.}"
if (( TARG_MINOR - CURR_MINOR != 1 )); then
  echo "ERROR: EKS upgrades must proceed exactly one minor version at a time (${CURRENT_VERSION} -> ${TARGET_VERSION} invalid)." >&2
  exit 1
fi

echo "=== 3. Check target (${TARGET_VERSION}) compatible add-on versions ==="
for addon in vpc-cni kube-proxy coredns eks-pod-identity-agent aws-ebs-csi-driver; do
  CURR_ADDON=$(aws eks describe-addon --region "$AWS_REGION" --cluster-name "$CLUSTER_NAME" --addon-name "$addon" --query 'addon.addonVersion' --output text 2>/dev/null || echo "not-installed")
  NEXT_ADDON=$(aws eks describe-addon-versions --region "$AWS_REGION" --kubernetes-version "$TARGET_VERSION" --addon-name "$addon" --query 'addons[0].addonVersions[0].addonVersion' --output text 2>/dev/null || echo "unknown")
  echo "${addon}: current=${CURR_ADDON} | target(${TARGET_VERSION})=${NEXT_ADDON}" | tee -a "$REPORT_DIR/addon-matrix.txt"
done

echo "=== 4. Verify Node Group scaling & 3 Ready nodes ==="
NODEGROUP_NAME="${CLUSTER_NAME}-workers"
aws eks describe-nodegroup \
  --region "$AWS_REGION" \
  --cluster-name "$CLUSTER_NAME" \
  --nodegroup-name "$NODEGROUP_NAME" \
  --query 'nodegroup.{Status:status,Version:version,Scaling:scalingConfig,UpdateConfig:updateConfig}' \
  --output json | tee "$REPORT_DIR/nodegroup.json"

kubectl get nodes -o wide --label-columns=topology.kubernetes.io/zone,node.kubernetes.io/instance-type | tee "$REPORT_DIR/nodes.txt"
READY_COUNT=$(kubectl get nodes --no-headers | awk '$2 == "Ready"' | wc -l)
if [[ "$READY_COUNT" -lt 3 ]]; then
  echo "ERROR: Expected at least 3 Ready nodes before upgrade, found ${READY_COUNT}." >&2
  exit 1
fi

echo "=== 5. Verify EduCloud Deployments, PDBs, and PVC readiness ==="
kubectl -n "$NAMESPACE" get deployments,pods,pdb,pvc,ingress -o wide | tee "$REPORT_DIR/educloud-baseline.txt"

UNREADY_DEPLOY=$(kubectl -n "$NAMESPACE" get deployments -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.status.readyReplicas}{" "}{.spec.replicas}{"\n"}{end}' | awk '$2 != $3 {print $1}')
if [[ -n "$UNREADY_DEPLOY" ]]; then
  echo "ERROR: Unhealthy deployments before upgrade: ${UNREADY_DEPLOY}" >&2
  exit 1
fi

echo "=== 6. Verify PostgreSQL SCRAM-SHA-256 auth matches educloud-secrets ==="
# Connect to the postgres pod IP (not 127.0.0.1, which uses pg_hba.conf trust)
# so secret/initdb drift is caught BEFORE any node drain begins.
SECRET_PW_HASH=$(kubectl -n "$NAMESPACE" get secret educloud-secrets -o jsonpath='{.data.PGPASSWORD}' | base64 -d | sha256sum | awk '{print $1}')
PG_ENV_HASH=$(kubectl -n "$NAMESPACE" exec deploy/postgres -- sh -c 'printf "%s" "$POSTGRES_PASSWORD" | sha256sum | awk "{print \$1}"')
if [[ "$SECRET_PW_HASH" != "$PG_ENV_HASH" ]]; then
  echo "ERROR: educloud-secrets PGPASSWORD differs from running postgres pod env! Sync before upgrading." >&2
  exit 1
fi
if ! kubectl -n "$NAMESPACE" get secret educloud-secrets -o jsonpath='{.data.PGPASSWORD}' \
  | kubectl -n "$NAMESPACE" exec -i deploy/postgres -- sh -c '
      set -eu
      PW="$(base64 -d)"
      POD_IP="$(hostname -i | awk "{print \$1}")"
      [ -n "$POD_IP" ]
      PGPASSWORD="$PW" psql -v ON_ERROR_STOP=1 -h "$POD_IP" -U "$POSTGRES_USER" -d postgres -tAc "SELECT 1" >/dev/null
    '; then
  echo "ERROR: PostgreSQL SCRAM-SHA-256 auth failed for educloud-secrets PGPASSWORD against pod IP! Sync ALTER ROLE before upgrading." >&2
  exit 1
fi
echo "PostgreSQL SCRAM-SHA-256 auth and secret fingerprint match."

echo "=== 7. Check Postgres EBS Volume ID for pre-upgrade snapshot backup ==="
PVC_PV=$(kubectl -n "$NAMESPACE" get pvc postgres-pvc -o jsonpath='{.spec.volumeName}')
EBS_VOL=$(kubectl get pv "$PVC_PV" -o jsonpath='{.spec.csi.volumeHandle}')
echo "Postgres PV=${PVC_PV} EBS_VOLUME_ID=${EBS_VOL}" | tee "$REPORT_DIR/postgres-volume.txt"
echo "Pre-upgrade snapshot command: aws ec2 create-snapshot --region ${AWS_REGION} --volume-id ${EBS_VOL} --description 'educloud-pre-upgrade-${CURRENT_VERSION}-to-${TARGET_VERSION}'"

echo "Pre-upgrade assessment passed. Reports saved in ${REPORT_DIR}."
