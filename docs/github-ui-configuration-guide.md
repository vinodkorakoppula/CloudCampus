# GitHub UI Configuration Guide (EduCloud CI/CD & Security Tools)

This guide gives exact **GitHub web UI** steps to configure Actions permissions, Docker Hub credentials, AWS OIDC variables, optional Infracost cost estimation, protected environments, and branch rulesets for:
- [.github/workflows/infra-pr-validation.yml](file:///vagrant/EduCloud/.github/workflows/infra-pr-validation.yml), [infra-plan.yml](file:///vagrant/EduCloud/.github/workflows/infra-plan.yml), [infra-apply.yml](file:///vagrant/EduCloud/.github/workflows/infra-apply.yml), [infra-post-provision-prowler.yml](file:///vagrant/EduCloud/.github/workflows/infra-post-provision-prowler.yml) (Stage 1 Infrastructure DevSecOps)
- [.github/workflows/educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml) (Stages 2–3 App DevSecOps CI/CD)

> **How tools are "installed" in GitHub:** TFLint, Checkov, OPA/Conftest, Gitleaks, Prowler, Semgrep CE, OSV-Scanner, Grype, Syft, and OWASP ZAP are installed/executed **automatically inside the GitHub Actions workflows**—you do **not** install them manually on your VM or add Marketplace apps. The only external UI/token tools you configure are **Docker Hub**, **AWS OIDC**, and (optionally) **Infracost** (`app.infracost.io`).

---

## Step 1 — Enable GitHub Actions & Least-Privilege Permissions

1. Open your GitHub repository → **Settings** tab.
2. In the left sidebar under **Code and automation**, click **Actions → General**.
3. Under **Actions permissions**, select **Allow all actions and reusable workflows** *(or **Allow select actions** and allow `actions/*`, `docker/*`, `aws-actions/*`, `hashicorp/*`, `anchore/*`)*.
4. Scroll to **Workflow permissions** and select **Read repository contents and packages permissions** (the workflows elevate `id-token: write`, `attestations: write`, and `security-events: write` only on the specific jobs that need them).
5. Click **Save**.
6. *(Optional)* Under **Artifact and log retention**, set retention (e.g., `30` days) and click **Save**.

---

## Step 2 — Create a Docker Hub Access Token (Docker Hub UI)

1. Sign in to [hub.docker.com](https://hub.docker.com).
2. Click your profile icon (top-right) → **Account Settings → Personal access tokens** (or **Security**).
3. Click **Generate new token**.
4. **Access token description**: `educloud-github-actions`
5. **Expiration date**: Set a reasonable expiry (e.g., 30–90 days).
6. **Access permissions**: **Read & Write** (do not grant Delete unless needed).
7. Click **Generate** and copy the token immediately (you will paste it into GitHub Secrets in Step 3).

---

## Step 3 — Add Repository Secrets (GitHub UI)

1. In your GitHub repo, go to **Settings → Secrets and variables → Actions**.
2. Stay on the **Secrets** tab → click **New repository secret** for each entry below:

| Secret Name | Value | Used By |
| :--- | :--- | :--- |
| `DOCKERHUB_USERNAME` | Your Docker Hub username | Stages 12–14 (Docker Hub push/pull) |
| `DOCKERHUB_TOKEN` | Token generated in Step 2 | Stages 12–14 (Docker Hub push/pull) |
| `AWS_ROLE_ARN` | `arn:aws:iam::165772574557:role/educloud-github-actions-eks-role` *(or split into `AWS_ROLE_PLAN_ARN`, `AWS_ROLE_APPLY_ARN`, `AWS_ROLE_PROWLER_ARN`)* | Stage 1 Pipelines B–D + Stage 14 EKS deploy |
| `INFRACOST_API_KEY` *(Optional)* | Free API key from `app.infracost.io` (GitHub login → Organization Settings → API key) | Stage 1 Pipeline A cost PR comments |

> **Note:** If you only want to run **Stages 1–11** (unit tests, SAST, SCA, Gitleaks, Grype, Checkov, Docker builds, Syft SBOMs) on a Pull Request, no secrets are required yet.

---

## Step 4 — Add Repository Variables (GitHub UI)

1. Still in **Settings → Secrets and variables → Actions**, switch to the **Variables** tab.
2. Click **New repository variable** and add each variable below:

| Variable Name | Recommended Value | Purpose |
| :--- | :--- | :--- |
| `DOCKERHUB_NAMESPACE` | `<your-dockerhub-username>` | Targets `docker.io/<DOCKERHUB_NAMESPACE>/educloud-<service>` |
| `DOCKERHUB_PRIVATE` | `false` *(or `true` if private repos)* | When `true`, Stage 14 creates `dockerhub-regcred` in EKS |
| `EKS_CLUSTER_NAME` | `educloud-eks-lab` | Target Amazon EKS cluster name |
| `AWS_REGION` | `us-east-2` | AWS region (`us-east-2` avoids `us-east-1` EIP quota limit) |
| `K8S_NAMESPACE` | `educloud` | Target Kubernetes namespace |
| `AWS_OIDC_ENABLED` | `true` *(keep `false` until AWS OIDC role exists)* | Gates Terraform `plan` and Stage 14 EKS deployment |
| `ADMIN_PRINCIPAL_ARNS` | `["arn:aws:iam::165772574557:user/git-user"]` | Grants local IAM user `kubectl` admin via EKS Access Entries |
| `ENABLE_EBS_CSI_DRIVER` | `true` *(or `false` for Stage 1-only)* | Enables `aws-ebs-csi-driver` add-on required by Stage 3 PostgreSQL PVC |
| `GRYPE_SEVERITY_CUTOFF` | `critical` *(change to `high` to tighten gate)* | Vulnerability threshold for Grype filesystem & image scans |
| `ENABLE_ATTESTATIONS` | `false` *(set `true` on public/Team/Enterprise repos)* | Controls `actions/attest-build-provenance` in Stage 12 |
| `INFRACOST_ENABLED` | `false` *(set `true` after adding `INFRACOST_API_KEY` secret)* | Enables Stage 1 Pipeline A Infracost PR comments |

---

## Step 5 — Create Protected Environments (`educloud-lab` & `educloud-eks`)

### 5.1 `infrastructure-plan` & `infrastructure-apply` (For Stage 1 Terraform Pipelines B & C)
1. Go to **Settings → Environments → New environment**.
2. Create **`infrastructure-plan`** (restrict deployment branches to `main`).
3. Create **`infrastructure-apply`**:
   - Check **Required reviewers** → add your GitHub username → **Save protection rules**.
   - Under **Deployment branches and tags**, select **Selected branches and tags** → `main`.

### 5.2 `educloud-eks` (For Stage 14 EKS Deployment)
1. Go back to **Settings → Environments → New environment**.
2. Name: `educloud-eks` → **Configure environment**.
3. Check **Required reviewers** → add your GitHub username → **Save protection rules**.
4. Under **Deployment branches and tags**, select **Selected branches and tags** and add:
   - Branch: `main`
   - Tag: `v*.*.*`
5. Scroll down to **Environment secrets** (inside `educloud-eks`) → click **Add environment secret** for each:

| Environment Secret | Example / How to Generate | Purpose |
| :--- | :--- | :--- |
| `EDUCLOUD_PGUSER` | `educloud` | PostgreSQL username injected into `educloud-secrets` |
| `EDUCLOUD_PGPASSWORD` | Run `openssl rand -base64 24 \| tr -d '/+='` | PostgreSQL password injected into `educloud-secrets` |
| `EDUCLOUD_JWT_SECRET` | Run `openssl rand -hex 32` | JWT signing key injected into `educloud-secrets` |

---

## Step 6 — Configure Branch Protection / Ruleset on `main` (GitHub UI)

> **Tip:** Push your branch and open one test Pull Request first so GitHub registers the check names in the search dropdown.

1. Go to **Settings → Rules → Rulesets → New ruleset → New branch ruleset** *(or **Settings → Branches → Add classic branch protection rule**)*.
2. **Ruleset Name**: `protect-main` | **Enforcement status**: `Active`.
3. Under **Target branches → Add target → Include default branch** (`main`).
4. Enable these rules:
   - **Restrict deletions**
   - **Block force pushes**
   - **Require a pull request before merging** (Required approvals: `1`; enable **Dismiss stale pull request approvals when new commits are pushed**)
   - **Require status checks to pass** → **Add checks** and select:
     - `Stage 1 - Checkout & Metadata`
     - `Stage 2-3 - Unit Tests (common)`
     - `Stage 2-3 - Unit Tests (api-gateway)`
     - `Stage 2-3 - Unit Tests (user-service)`
     - `Stage 2-3 - Unit Tests (course-service)`
     - `Stage 2-3 - Unit Tests (enrollment-service)`
     - `Stage 2-3 - Unit Tests (progress-service)`
     - `Stage 2-3 - Unit Tests (assessment-service)`
     - `Stage 2-3 - Unit Tests (notification-service)`
     - `Stage 2-3 - Unit Tests (frontend)`
     - `Stage 4 - SAST (Semgrep CE)`
     - `Stage 5 - SCA (OSV-Scanner & npm audit)`
     - `Stage 6 - Secret Scan (Gitleaks)`
     - `Stage 7 - Filesystem Scan (Grype)`
     - `Stage 8 - IaC Scan (Checkov)`
     - `Stage 9 - Build App Artifacts`
     - `Stage 10-11 - Build & Scan (frontend)` through `(notification-service)`
     - `Job 1 - Checkout & Metadata`
     - `Jobs 2-4 - Terraform Fmt, Init & Validate`
     - `Job 5 - TFLint (AWS Ruleset)`
     - `Job 6 - Gitleaks Secret Scan`
     - `Job 7 - Checkov IaC Scan`
     - `Job 8 - OPA / Conftest (Source HCL2 Policy)`
     - `Job 9 - Infracost Cost Estimate`
5. *(Optional)* Add a **Bypass list** (Repository admin only) for controlled emergency hotfixes, then click **Create**.

---

## Step 7 — Run, Approve & Inspect Reports in the GitHub UI

### Triggering a Run
- **Pull Request to `main`**: Automatically runs **Stages 1–11** (tests, scans, SBOMs, container builds without pushing).
- **Manual Run (`Actions` tab)**:
  1. Click **Actions → EduCloud DevSecOps CI/CD Pipeline → Run workflow**.
  2. Choose options:
     - To test CI + Docker Hub push + OWASP ZAP DAST without touching EKS yet: `publish_images = true`, `deploy_to_eks = false`.
     - For a full end-to-end release: `publish_images = true`, `deploy_to_eks = true`, `run_k6_baseline = true`.
  3. Click **Run workflow**.

### Approving Stage 14 (`educloud-eks`)
1. When Stages 1–13 finish, the run pauses with a **Waiting** badge on `Stage 14 - Deploy to Amazon EKS`.
2. Open the workflow run → click **Review deployments**.
3. Check `educloud-eks` → click **Approve and deploy**.

### Reviewing Artifacts & Reports
Open any completed workflow run and scroll to **Artifacts** at the bottom:
- `test-report-<service>` — unit test outputs and coverage
- `sast-semgrep-report` — `semgrep.sarif` and `semgrep.json`
- `sca-dependency-reports` — `osv-scanner.json`, `osv-scanner.txt`, and `npm-audit-*.json`
- `secret-scan-gitleaks` — `gitleaks.json`
- `grype-filesystem-report` — `results.json`
- `iac-checkov-report` — Checkov CLI/JSON outputs
- `educloud-app-artifacts` — compiled frontend `dist/` and backend packages
- `image-security-<service>` — Syft SPDX SBOM (`*.spdx.json`), OSV SBOM scan, and Grype image scan
- `published-image-digests` — exact `@sha256:` image digests
- `dast-owasp-zap-report` — OWASP ZAP HTML, JSON, and Markdown reports
- `eks-deployment-evidence` — deployed digests and `k6-summary.json` baseline metrics
