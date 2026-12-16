# Stage 3 — Enterprise DevSecOps CI/CD & EKS Deployment Guide

## 1. Toolchain & Security Mapping

| Stage | Tool | Security / Engineering Purpose | Runs Directly in GitHub Actions? | External Token / Account? | Excluded Hosted/Paid Features |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | GitHub Actions | Orchestration, environment gates, artifact storage | Yes | GitHub repo | — |
| 2–3 | `npm ci`, `node --test`, `vitest` | Deterministic lockfile installs, unit tests & coverage | Yes | No | — |
| 4 | **Semgrep CE** (`semgrep/semgrep`) | Open-source SAST for JavaScript, Node.js, React | Yes | No | Semgrep Cloud App / Pro |
| 5 | **OSV-Scanner** + `npm audit` | SCA against `package-lock.json` & Syft SBOMs | Yes | No | — |
| 6 | **Gitleaks** | Secret scanning across working tree & git history | Yes | No (OSS CLI; note private org license terms) | Gitleaks Enterprise |
| 7 | **Grype** (`anchore/scan-action`) | Filesystem vulnerability scan scoped to `app/` | Yes | No | — |
| 8 | **Checkov** | IaC & config scan (Terraform, Dockerfiles, K8s) | Yes | No | Prisma Cloud / Bridgecrew |
| 9 | Vite + clean package staging | Build frontend `dist/` & clean backend artifacts | Yes | No | — |
| 10 | Docker Buildx / BuildKit | Multi-stage non-root builds for all 8 images | Yes | No | — |
| 11 | **Syft** + **Grype** + **OSV-Scanner** | Per-image SPDX SBOM + image CVE gate before push | Yes | No | — |
| 12 | **Docker Hub** + `attest-build-provenance` | Immutable tag & `@sha256` digest publishing | Push via CLI | `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | — |
| 13 | **OWASP ZAP Baseline** | Isolated DAST against running test stack | Yes | No | — |
| 14 | **AWS OIDC** + `kubectl` + `k6` | Reviewer-gated EKS deploy + E2E + HTTP baseline | Yes | `AWS_ROLE_ARN` + EKS Access Entry | — |

---

## 2. Pipeline Flow

```mermaid
flowchart TD
    S1["Stage 1: Checkout & Meta"] --> S23["Stages 2-3: npm ci + Unit Tests & Coverage (9 targets)"]
    S1 --> S4["Stage 4: Semgrep CE SAST"]
    S1 --> S5["Stage 5: OSV-Scanner + npm audit"]
    S1 --> S6["Stage 6: Gitleaks Secret Scan"]
    S1 --> S7["Stage 7: Grype FS Scan (app/)"]
    S1 --> S8["Stage 8: Checkov IaC Scan"]

    S23 & S4 & S5 & S6 & S7 & S8 --> S9["Stage 9: Build App Artifacts"]
    S9 --> S1011["Stages 10-11: Buildx + Syft SBOM + Grype Image Scan (8 images)"]
    S1011 -->|"main / tag only"| S12["Stage 12: Push Docker Hub + Record @sha256 Digests"]
    S12 --> S13["Stage 13: Isolated Compose + Health + OWASP ZAP DAST + Teardown"]
    S13 -->|"educloud-eks Env Approval"| S14["Stage 14: Deploy @sha256 Digests to EKS + E2E + k6 Baseline"]
```

- **Why DAST runs in Stage 13 (after image push, before EKS promotion)**: DAST requires a live HTTP target. Stage 13 boots an isolated Docker Compose deployment on the GitHub runner using the exact pushed `@sha256:` image digests, validates `/api/health/services` and `/health/live`, runs OWASP ZAP Baseline, archives the ZAP report, tears down containers/volumes, and then promotes those exact tested digests to EKS in Stage 14.

---

## 3. GitHub Repository Setup Checklist

> For exact click-by-click instructions in the GitHub web interface, see [github-ui-configuration-guide.md](file:///vagrant/EduCloud/docs/github-ui-configuration-guide.md).

### 3.1 Secrets
- **Repository Secrets**:
  - `DOCKERHUB_USERNAME` — dedicated Docker Hub account or bot username
  - `DOCKERHUB_TOKEN` — narrowly scoped Docker Hub Personal Access Token (Read & Write for `educloud-*` repos only)
  - `AWS_ROLE_ARN` — GitHub OIDC IAM role ARN (see Section 4)
- **Environment Secrets (`educloud-eks` Environment)**:
  - `EDUCLOUD_PGUSER` (e.g., `educloud`)
  - `EDUCLOUD_PGPASSWORD` (strong database password)
  - `EDUCLOUD_JWT_SECRET` (random 64-char hex secret)

### 3.2 Repository Variables (`Settings → Secrets and variables → Actions → Variables`)
- `DOCKERHUB_NAMESPACE`: your Docker Hub username or organization (e.g., `myorg`)
- `DOCKERHUB_PRIVATE`: `false` (set `true` if your Docker Hub repos are private so Stage 14 creates `dockerhub-regcred`)
- `EKS_CLUSTER_NAME`: `educloud-eks-lab`
- `AWS_REGION`: `us-east-2`
- `K8S_NAMESPACE`: `educloud`
- `AWS_OIDC_ENABLED`: `true`
- `GRYPE_SEVERITY_CUTOFF`: `critical` (set `high` to tighten gate)
- `ENABLE_ATTESTATIONS`: `false` (set `true` if repository is public or plan supports GitHub Artifact Attestations)

### 3.3 Protected Environment (`educloud-eks`)
1. Create GitHub Environment **`educloud-eks`**.
2. Enable **Required reviewers** and assign approvers.
3. Restrict deployment branches to `main` and `v*.*.*` tags.

### 3.4 Branch Protection / Repository Rulesets (`main`)
- Require pull requests before merging (minimum 1 approval).
- Disable direct pushes to `main` (allow emergency bypass only for designated repository admins with audit logging).
- Require status checks to pass before merging:
  - `Stage 2-3 - Unit Tests (...)`
  - `Stage 4 - SAST (Semgrep CE)`
  - `Stage 5 - SCA (OSV-Scanner & npm audit)`
  - `Stage 6 - Secret Scan (Gitleaks)`
  - `Stage 7 - Filesystem Scan (Grype)`
  - `Stage 8 - IaC Scan (Checkov)`
  - `Stage 10-11 - Build & Scan (...)`

---

## 4. Docker Hub Naming, Tagging & AWS OIDC EKS Access

### Docker Hub Strategy
- **Image naming**: `docker.io/<DOCKERHUB_NAMESPACE>/educloud-<service>` for `frontend`, `api-gateway`, `user-service`, `course-service`, `enrollment-service`, `progress-service`, `assessment-service`, and `notification-service`.
- **Immutable tags**: Every CI build tags with `sha-<12_char_commit>` (plus semver tag `v*.*.*` on tag pushes). Never rely on `:latest`.
- **Digest promotion**: Stage 14 writes `digest: sha256:...` into `k8s/overlays/eks/kustomization.yaml`, guaranteeing EKS pulls the exact bytes scanned by Grype and tested by OWASP ZAP.
- **Rate limits & private repos**: Public Docker Hub repos pull cleanly on 3 nodes, though shared NAT Gateway IPs are subject to Docker Hub's unauthenticated pull limits. For higher pull reliability or private repos, set `DOCKERHUB_PRIVATE=true` so Stage 14 provisions `dockerhub-regcred` automatically.

### Granting the GitHub OIDC Role Access to EKS
Because Stage 1 EKS uses `authentication_mode = "API"`, add the GitHub OIDC role ARN to `admin_principal_arns` in `/vagrant/EduCloud/infra/terraform/terraform.tfvars` (or create an EKS Access Entry):
```bash
aws eks create-access-entry \
  --region us-east-2 \
  --cluster-name educloud-eks-lab \
  --principal-arn arn:aws:iam::<ACCOUNT_ID>:role/educloud-github-actions-eks-role

aws eks associate-access-policy \
  --region us-east-2 \
  --cluster-name educloud-eks-lab \
  --principal-arn arn:aws:iam::<ACCOUNT_ID>:role/educloud-github-actions-eks-role \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy \
  --access-scope type=cluster
```
Also attach `eks:DescribeCluster` on `arn:aws:eks:*:<ACCOUNT_ID>:cluster/educloud-eks-lab` to the GitHub OIDC role policy.

---

## 5. Security Gates, Remediation & Exception Process

- **Failure handling**: Jobs do not wrap scanners in `|| true` to fake success. Reports are uploaded with `if: always()` so findings are preserved even when a gate fails.
- **Secret exposure remediation**: If Gitleaks detects a committed credential, **rotate/revoke the credential immediately** at the provider; removing it only in a new commit leaves it in Git history.
- **Vulnerability / SAST exception process**:
  1. Document an entry in `.grype.yaml` (or `.checkov.yaml`) with **Owner**, **Justification**, **Expiry Date**, and **Remediation Plan**.
  2. Require security/maintainer PR review before merging an exception.
  3. Review and expire exceptions regularly.

---

## 6. Troubleshooting & Rollback

- **Grype / OSV blocks promotion**: Inspect `image-security-<service>` or `sca-dependency-reports` artifacts, bump the dependency in `package.json` + `package-lock.json` (`npm install --package-lock-only`), or update the pinned base image tag in the Dockerfile.
- **Rollback an EKS deployment**:
  ```bash
  kubectl -n educloud rollout history deployment/<service>
  kubectl -n educloud rollout undo deployment/<service>
  ```
  Or re-run `EduCloud DevSecOps CI/CD Pipeline` on the last known-good Git commit / tag.
