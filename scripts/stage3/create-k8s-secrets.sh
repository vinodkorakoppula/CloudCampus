#!/usr/bin/env bash
# Create or update the `educloud-secrets` Kubernetes Secret without committing
# sensitive values to Git.
#
# Safety against PostgreSQL credential drift:
# - If `educloud-secrets` already exists and PGPASSWORD is not explicitly set,
#   this script refuses to silently overwrite it with a random password unless
#   FORCE_ROTATE_SECRET=true is passed.
# - When updating an existing secret while `deployment/postgres` is running,
#   it automatically syncs the PostgreSQL role password via stdin (no secret
#   in argv or logs), verifies SCRAM-SHA-256 auth against the postgres pod IP
#   (never relying on 127.0.0.1 trust), and restarts postgres (if its env is
#   stale) plus the 6 backend deployments so no drift remains dormant.
#
# Usage:
#   PGUSER=educloud PGPASSWORD=... JWT_SECRET=... ./scripts/stage3/create-k8s-secrets.sh
set -euo pipefail

NAMESPACE="${NAMESPACE:-educloud}"
PGUSER="${PGUSER:-educloud}"
PGPASSWORD="${PGPASSWORD:-}"
JWT_SECRET="${JWT_SECRET:-}"
FORCE_ROTATE_SECRET="${FORCE_ROTATE_SECRET:-false}"
SYNC_POSTGRES_PASSWORD="${SYNC_POSTGRES_PASSWORD:-auto}"

SECRET_EXISTS="false"
OLD_PW_HASH=""
if kubectl -n "$NAMESPACE" get secret educloud-secrets >/dev/null 2>&1; then
  SECRET_EXISTS="true"
  OLD_PW_HASH="$(kubectl -n "$NAMESPACE" get secret educloud-secrets -o jsonpath='{.data.PGPASSWORD}' | base64 -d | sha256sum | awk '{print $1}')"
fi

if [[ "$SECRET_EXISTS" == "true" && -z "$PGPASSWORD" && "$FORCE_ROTATE_SECRET" != "true" ]]; then
  echo "ERROR: Secret educloud-secrets already exists in namespace '${NAMESPACE}'." >&2
  echo "Refusing to silently generate a new random PGPASSWORD (this causes PostgreSQL auth drift on restart/upgrade)." >&2
  echo "To keep the existing secret, skip this script. To rotate explicitly, pass PGPASSWORD=... or FORCE_ROTATE_SECRET=true." >&2
  exit 1
fi

if [[ -z "$PGPASSWORD" ]]; then
  PGPASSWORD="$(openssl rand -base64 24 | tr -d '/+=')"
  echo "Generated random PGPASSWORD in-memory."
fi

if [[ -z "$JWT_SECRET" ]]; then
  if [[ "$SECRET_EXISTS" == "true" ]]; then
    JWT_SECRET="$(kubectl -n "$NAMESPACE" get secret educloud-secrets -o jsonpath='{.data.JWT_SECRET}' | base64 -d)"
    echo "Preserved existing JWT_SECRET."
  else
    JWT_SECRET="$(openssl rand -hex 32)"
    echo "Generated random JWT_SECRET in-memory."
  fi
fi

NEW_PW_HASH="$(printf '%s' "$PGPASSWORD" | sha256sum | awk '{print $1}')"

kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -

kubectl -n "$NAMESPACE" create secret generic educloud-secrets \
  --from-literal=PGUSER="$PGUSER" \
  --from-literal=PGPASSWORD="$PGPASSWORD" \
  --from-literal=JWT_SECRET="$JWT_SECRET" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "Secret educloud-secrets applied to namespace ${NAMESPACE}."

SHOULD_SYNC="false"
if [[ "$SYNC_POSTGRES_PASSWORD" == "true" ]]; then
  SHOULD_SYNC="true"
elif [[ "$SYNC_POSTGRES_PASSWORD" == "auto" && "$SECRET_EXISTS" == "true" && "$OLD_PW_HASH" != "$NEW_PW_HASH" ]]; then
  SHOULD_SYNC="true"
fi

if [[ "$SHOULD_SYNC" == "true" ]] && kubectl -n "$NAMESPACE" get deployment postgres >/dev/null 2>&1; then
  echo "PGPASSWORD rotated on an existing cluster; syncing PostgreSQL role password..."
  kubectl -n "$NAMESPACE" rollout status deployment/postgres --timeout=120s
  PG_ENV_HASH="$(kubectl -n "$NAMESPACE" exec deploy/postgres -- sh -c 'printf "%s" "$POSTGRES_PASSWORD" | sha256sum | awk "{print \$1}"')"

  kubectl -n "$NAMESPACE" get secret educloud-secrets -o jsonpath='{.data.PGPASSWORD}' \
    | kubectl -n "$NAMESPACE" exec -i deploy/postgres -- sh -c '
        set -eu
        PW="$(base64 -d)"
        POD_IP="$(hostname -i | awk "{print \$1}")"
        if [ -z "$POD_IP" ]; then
          echo "ERROR: Could not resolve postgres pod IP." >&2
          exit 1
        fi
        U_SQL="$(printf "%s" "$POSTGRES_USER" | sed "s/\"/\"\"/g")"
        PW_SQL="$(printf "%s" "$PW" | sed "s/'\''/'\'''\''/g")"
        printf "SET standard_conforming_strings = on;\nALTER ROLE \"%s\" WITH PASSWORD '\''%s'\'';\n" "$U_SQL" "$PW_SQL" \
          | psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres >/dev/null
        PGPASSWORD="$PW" psql -v ON_ERROR_STOP=1 -h "$POD_IP" -U "$POSTGRES_USER" -d postgres -tAc "SELECT 1" >/dev/null
        echo "PostgreSQL role password synced and verified via SCRAM-SHA-256."
      '

  if [[ "$PG_ENV_HASH" != "$NEW_PW_HASH" ]]; then
    echo "Restarting deployment/postgres so pod env matches educloud-secrets..."
    kubectl -n "$NAMESPACE" rollout restart deployment/postgres
    kubectl -n "$NAMESPACE" rollout status deployment/postgres --timeout=180s
  fi

  echo "Restarting 6 backend deployments to pick up rotated educloud-secrets..."
  kubectl -n "$NAMESPACE" rollout restart deployment \
    user-service course-service enrollment-service \
    progress-service assessment-service notification-service
  for deploy in user-service course-service enrollment-service progress-service assessment-service notification-service; do
    kubectl -n "$NAMESPACE" rollout status "deployment/${deploy}" --timeout=180s
  done
  echo "PostgreSQL and all 6 backend deployments are synced and healthy."
fi
