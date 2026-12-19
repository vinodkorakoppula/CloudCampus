# EduCloud Application Build & DevSecOps Pipeline Flow

This document explains the end-to-end execution flow of the EduCloud application CI/CD pipeline defined in [educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml).

---

## 1. End-to-End Pipeline Architecture

```mermaid
flowchart TD
    T["Triggers: PR to main / Push to main / Tag v*.*.* / workflow_dispatch"] --> S1["Stage 1: checkout_meta (sha-12char tag + promotion flags)"]

    S1 --> S23["Stages 2-3: unit_tests (9-target matrix + coverage)"]
    S1 --> S4["Stage 4: sast_semgrep (Semgrep CE)"]
    S1 --> S5["Stage 5: sca_dependencies (OSV-Scanner + npm audit)"]
    S1 --> S6["Stage 6: secret_scan_gitleaks (Gitleaks full history)"]
    S1 --> S7["Stage 7: filesystem_scan_grype (Grype on app/)"]
    S1 --> S8["Stage 8: iac_scan_checkov (Checkov: Terraform, Dockerfiles, K8s)"]

    S23 --> S9
    S4 --> S9
    S5 --> S9
    S6 --> S9
    S7 --> S9
    S8 --> S9

    S9["Stage 9: build_app_artifacts (Vite dist + clean backend bundle)"] --> S1011["Stages 10-11: build_and_scan_images (8 services: Buildx + Syft SBOM + OSV + Grype)"]

    S1011 -->|"should_publish=true and AWS_OIDC_ENABLED=true"| S12["Stage 12: publish_ecr (OIDC + ECR push + digests.json)"]
    S1011 -->|"Pull Request"| PR_END["PR Gate Complete (No Push / No Deploy)"]

    S12 --> S13["Stage 13: dast_isolated_test (Compose @sha256 + Health + OWASP ZAP + Teardown)"]
    S13 -->|"should_deploy=true, AWS_OIDC_ENABLED=true, educloud-eks Env Approval"| S14["Stage 14: deploy_eks (Kustomize @sha256 + EKS rollout + E2E + k6 baseline)"]
```

---

## 2. Triggers & Execution Modes

| Event | `should_publish` | `should_deploy` | Stages Executed | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `pull_request` (`main`) | `false` | `false` | **Stages 1–11** | Concurrency cancels older in-flight PR runs (`cancel-in-progress: true`). Validates code, security, builds, and images without pushing to ECR. |
| `push` (`main` or `v*.*.*`) | `true` | `true` | **Stages 1–14** | Full CI/CD promotion (if `vars.AWS_OIDC_ENABLED == 'true'`). Tag pushes also add `<release_tag>` alongside `sha-<12chars>` in ECR. |
| `workflow_dispatch` | `inputs.publish_images` | `inputs.deploy_to_eks` | **Stages 1–11** (+ 12–13 / 14 per inputs) | Optional `run_k6_baseline` toggle (default `true`) controls the 2-minute k6 load test in Stage 14. |

---

## 3. Stage-by-Stage Execution Flow

### Stage 1 — Checkout & Metadata (`checkout_meta`)
- Checks out the exact commit SHA (`actions/checkout`).
- Computes:
  - `short_sha`: first 12 characters of `GITHUB_SHA`.
  - `image_tag`: `sha-<short_sha>` (immutable tag for every build).
  - `release_tag`: `GITHUB_REF_NAME` if triggered by a `v*.*.*` tag, otherwise empty.
  - `should_publish` / `should_deploy`: promotion booleans consumed by Stages 12 and 14.
- Writes a run summary to `GITHUB_STEP_SUMMARY`.

---

### Stages 2–8 — Parallel Shift-Left Quality & Security Gates
All 6 jobs below start **in parallel** immediately after `checkout_meta`, and **all 6 must succeed** before Stage 9 starts.

| Stage | Job ID | Scope / Targets | Tooling | Blocking Condition & Artifacts |
| :--- | :--- | :--- | :--- | :--- |
| **2–3** | `unit_tests` | 9-target matrix (`common`, `api-gateway`, `user-service`, `course-service`, `enrollment-service`, `progress-service`, `assessment-service`, `notification-service`, `frontend`) with `fail-fast: true` | `.github/actions/setup-educloud-node` + `npm run test:coverage` | Fails on any test error; uploads `test-report-<target>` (14 days) with `if: always()`. |
| **4** | `sast_semgrep` | `/src/app` | `semgrep/semgrep:1.99.0` (`p/javascript`, `p/react`, `p/nodejs`, `--severity ERROR`) | Fails on `ERROR`-level findings; uploads `sast-semgrep-report` (`semgrep.sarif`, `semgrep.json`). |
| **5** | `sca_dependencies` | All lockfiles in `app/` + `app/packages/common` + `app/services/*` | `ghcr.io/google/osv-scanner:v1.9.1` + `npm audit --omit=dev --json` (Node `20.18.1`) | Fails on OSV vulnerabilities; uploads `sca-dependency-reports` (`osv-scanner.*`, `npm-audit-*.json`). |
| **6** | `secret_scan_gitleaks` | Full Git history (`fetch-depth: 0`) | `zricethezav/gitleaks:v8.21.2` with `.gitleaks.toml` | Fails if any leaked secret is found; uploads `secret-scan-gitleaks` (`gitleaks.json`). |
| **7** | `filesystem_scan_grype` | `app/` directory | `anchore/scan-action` (Grype) | Fails at `GRYPE_SEVERITY_CUTOFF` (default `critical`); uploads `grype-filesystem-report` (`results.json`). |
| **8** | `iac_scan_checkov` | `infra/terraform`, `app/services`, plus rendered `k8s/overlays/eks` and `k8s/network-policies` | `kubectl kustomize` + `bridgecrew/checkov:3.4.15` (`.checkov.yaml`) | Fails on Checkov policy violations; uploads `iac-checkov-report`. |

---

### Stage 9 — Application Build Artifacts (`build_app_artifacts`)
- **Depends on**: `unit_tests`, `sast_semgrep`, `sca_dependencies`, `secret_scan_gitleaks`, `filesystem_scan_grype`, `iac_scan_checkov`.
- **Actions**:
  1. Installs locked dependencies for `app/services/frontend` via `.github/actions/setup-educloud-node`.
  2. Runs `npm --prefix app/services/frontend run build` to compile the Vite production bundle.
  3. Stages `dist-artifacts/frontend/`, `dist-artifacts/common-src/`, and clean source + `package*.json` for the 7 backend services (`api-gateway`, `user-service`, `course-service`, `enrollment-service`, `progress-service`, `assessment-service`, `notification-service`) with **no secrets**.
  4. Uploads artifact `educloud-app-artifacts` (14-day retention).

---

### Stages 10–11 — Container Build, SBOM & Pre-Push Image Gate (`build_and_scan_images`)
- **Depends on**: `checkout_meta`, `build_app_artifacts`.
- **Matrix**: Runs in parallel across all **8 services** (`fail-fast: false` so every service's report is visible in one run):
  `frontend`, `api-gateway`, `user-service`, `course-service`, `enrollment-service`, `progress-service`, `assessment-service`, `notification-service`.
- **Per-Service Steps**:
  1. **Local Build (`load: true`, `push: false`)**: `docker/build-push-action` builds `./app/services/<svc>/Dockerfile` (context `./app`) using GitHub Actions layer cache (`scope=<svc>`), tagged locally as `educloud/<svc>:sha-<short_sha>`.
  2. **SBOM Generation**: `anchore/sbom-action` generates `sbom-<svc>.spdx.json` (SPDX JSON).
  3. **SBOM Vulnerability Cross-Check**: `ghcr.io/google/osv-scanner:v1.9.1 --sbom=...` creates `osv-sbom-<svc>.json` (supplementary report).
  4. **Pre-Push Image CVE Gate**: `anchore/scan-action` (Grype) scans the local image and fails the job (`fail-build: "true"`) if vulnerabilities meet or exceed `GRYPE_SEVERITY_CUTOFF` (default `critical`).
  5. **Evidence Upload**: Always uploads `image-security-<svc>` (`sbom-<svc>.spdx.json`, `osv-sbom-<svc>.json`, `results.json`).

---

### Stage 12 — Publish Approved Images to Amazon ECR (`publish_ecr`)
- **Depends on**: `checkout_meta`, `build_and_scan_images`.
- **Condition**: `needs.checkout_meta.outputs.should_publish == 'true' && vars.AWS_OIDC_ENABLED == 'true'`.
- **Steps**:
  1. Assumes `secrets.AWS_ROLE_ARN` via `aws-actions/configure-aws-credentials` (GitHub OIDC `id-token: write`).
  2. Logs in to Amazon ECR via `aws-actions/amazon-ecr-login`.
  3. Builds/pushes all 8 images (reusing the Stage 10 Buildx GHA layer cache) to `<registry>/educloud/<svc>:sha-<short_sha>` (plus `:<release_tag>` on tag builds) and records each immutable `@sha256:...` digest into `digests.json`.
  4. Optionally runs `actions/attest-build-provenance` on `digests.json` if `vars.ENABLE_ATTESTATIONS == 'true'`.
  5. Uploads artifact `published-image-digests` containing `digests.json` (30-day retention).

---

### Stage 13 — Isolated DAST Test (`dast_isolated_test`)
- **Depends on**: `checkout_meta`, `publish_ecr`.
- **Purpose**: Dynamically test the exact container bytes pushed to ECR **before** touching EKS.
- **Steps**:
  1. Downloads `published-image-digests` (`digests.json`).
  2. Authenticates to AWS via OIDC and logs in to Amazon ECR (`amazon-ecr-login`).
  3. Generates ephemeral runtime credentials in `app/.env` (`openssl rand -hex` for `POSTGRES_PASSWORD` and `JWT_SECRET`, `SEED_DEMO_DATA=true`) and rewrites `app/docker-compose.yml` into `app/docker-compose.dast.yml` using the exact `@sha256` `imageRef`s from `digests.json`.
  4. Boots the full stack (`docker compose up -d`) and polls `http://localhost:3000/api/health/services` and `http://localhost:8080/health/live` (up to 30 attempts × 3s).
  5. Runs **OWASP ZAP Baseline** (`ghcr.io/zaproxy/zaproxy:stable` against `http://localhost:8080` with `.zap/rules.tsv`):
     - Exit `0`: clean pass.
     - Exit `2`: warnings only (allowed; archived for review).
     - Exit `1` or `>2`: FAIL-level findings → aborts pipeline before EKS deployment.
  6. Always tears down containers/volumes (`docker compose ... down -v`), deletes temporary files, and uploads `dast-owasp-zap-report`.

---

### Stage 14 — Deploy to Amazon EKS & Post-Deploy Verification (`deploy_eks`)
- **Depends on**: `checkout_meta`, `dast_isolated_test`.
- **Condition**: `needs.checkout_meta.outputs.should_deploy == 'true' && vars.AWS_OIDC_ENABLED == 'true'`.
- **Protection Gate**: Runs in the **`educloud-eks`** GitHub Environment (pauses for Required Reviewer approval when configured).
- **Steps**:
  1. Downloads `published-image-digests` (`digests.json`).
  2. Assumes `secrets.AWS_ROLE_ARN` via OIDC and configures `kubectl` (`aws eks update-kubeconfig --name educloud-eks-lab --region us-east-2`).
  3. Ensures namespace `educloud` exists and creates/updates Kubernetes secret `educloud-secrets` from `educloud-eks` Environment secrets (`EDUCLOUD_PGUSER`, `EDUCLOUD_PGPASSWORD`, `EDUCLOUD_JWT_SECRET`).
  4. Rewrites [kustomization.yaml](file:///vagrant/EduCloud/k8s/overlays/eks/kustomization.yaml) in memory on the runner to pin each microservice's `newName` and exact `@sha256` `digest` from `digests.json` (removing `newTag`), then runs `kubectl apply -k k8s/overlays/eks`.
  5. Waits (`--timeout=300s`) for all 9 deployments (`postgres` + 8 microservices) to report ready.
  6. Polls Ingress `educloud-ingress` for the AWS ALB hostname (up to 30 × 10s), waits for `http://<ALB_HOST>/api/health/services`, and runs:
     - **Live E2E acceptance suite**: `EDUCLOUD_BASE_URL=http://<ALB_HOST> node --test app/tests/e2e/acceptance.test.mjs`.
     - **Baseline load test** (when `inputs.run_k6_baseline` is `true`): `grafana/k6:0.54.0 run tests/load/k6-baseline.js` (`VUS=5`, `DURATION=2m`).
  7. Uploads `eks-deployment-evidence` (`digests.json` and `k6-summary.json`, 30-day retention).

---

## 4. Artifact & Digest Handoff Chain

```mermaid
flowchart LR
    S23["Stages 2-8 Reports"] -->|"Archived 14d"| ART1["test / sast / sca / gitleaks / grype / checkov artifacts"]
    S9["Stage 9: Frontend dist + backend sources"] -->|"educloud-app-artifacts"| ART2["Staged clean build outputs"]
    S1011["Stages 10-11: Local images"] -->|"image-security-svc"| ART3["SPDX SBOM + OSV + Grype reports"]
    S12["Stage 12: ECR Push"] -->|"published-image-digests"| DIG["digests.json (@sha256 per service)"]
    DIG -->|"Pulls exact bytes"| S13["Stage 13: DAST Compose"]
    DIG -->|"Pins Kustomize overlay"| S14["Stage 14: EKS Rollout"]
    S14 -->|"eks-deployment-evidence"| ART4["digests.json + k6-summary.json"]
```

---

## 5. Related Documentation
- Workflow definition: [educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml)
- GitHub UI secrets, variables & environments: [github-ui-configuration-guide.md](file:///vagrant/EduCloud/docs/github-ui-configuration-guide.md)
- IAM OIDC role & ECR permissions setup: [github-oidc-cicd-setup.md](file:///vagrant/EduCloud/docs/github-oidc-cicd-setup.md)
- Stage 3 toolchain & security policy guide: [stage-3-devsecops-cicd-guide.md](file:///vagrant/EduCloud/docs/stage-3-devsecops-cicd-guide.md)
- Stage 3 EKS deployment details: [stage-3-eks-deployment-guide.md](file:///vagrant/EduCloud/docs/stage-3-eks-deployment-guide.md)
