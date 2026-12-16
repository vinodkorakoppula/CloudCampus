#!/usr/bin/env bash
# Create or update the `educloud-secrets` Kubernetes Secret without committing
# sensitive values to Git.
# Usage:
#   PGUSER=educloud PGPASSWORD=... JWT_SECRET=... ./scripts/stage3/create-k8s-secrets.sh
set -euo pipefail

NAMESPACE="${NAMESPACE:-educloud}"
PGUSER="${PGUSER:-educloud}"
PGPASSWORD="${PGPASSWORD:-}"
JWT_SECRET="${JWT_SECRET:-}"

if [[ -z "$PGPASSWORD" ]]; then
  PGPASSWORD="$(openssl rand -base64 24 | tr -d '/+=')"
  echo "Generated random PGPASSWORD in-memory."
fi

if [[ -z "$JWT_SECRET" ]]; then
  JWT_SECRET="$(openssl rand -hex 32)"
  echo "Generated random JWT_SECRET in-memory."
fi

kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -

kubectl -n "$NAMESPACE" create secret generic educloud-secrets \
  --from-literal=PGUSER="$PGUSER" \
  --from-literal=PGPASSWORD="$PGPASSWORD" \
  --from-literal=JWT_SECRET="$JWT_SECRET" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "Secret educloud-secrets applied to namespace ${NAMESPACE}."
