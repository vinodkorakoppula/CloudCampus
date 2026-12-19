# EduCloud End-to-End Project Flow (From Initial Setup to Execution & Teardown)

This master runbook walks through the complete lifecycle of EduCloud from scratch: AWS OIDC/IAM setup, EC2 self-hosted runner provisioning, Stage 1 EKS + ECR infrastructure pipelines, Stage 3 DevSecOps CI/CD app build & EKS deployment, Stage 4 controlled EKS upgrade, and clean teardown.

---

## High-Level Execution Sequence

```mermaid
flowchart TD
    P0["Phase 0: AWS IAM OIDC + GitHub UI Setup"] --> P1["Phase 1: Provision & Register EC2 Runner (infra/github-runner)"]
    P1 --> P1B["Set RUNNER_LABEL=educloud + Push Code to main"]
    P1B --> P2A["Phase 2: Infra Pipeline A & B (Validate + Plan)"]
    P2A --> P2C["Phase 2: Infra Pipeline C (Apply EKS + 8 ECR Repos) -> Pipeline D (Prowler)"]
    P2C --> P3["Phase 3: Verify EBS CSI + Install AWS Load Balancer Controller"]
    P3 --> P4["Phase 4: App DevSecOps Pipeline (Stages 1-11 -> Stage 12 ECR -> Stage 13 ZAP DAST -> Stage 14 EKS Deploy)"]
    P4 --> P5["Phase 5: Stage 4 EKS Upgrade (precheck -> control plane -> nodegroup -> postcheck)"]
    P5 --> P6["Phase 6: Teardown (Delete Ingress/Namespace -> Infra Pipeline C Destroy -> Destroy Runner)"]
```

---

## Phase 0 — One-Time AWS OIDC, IAM & GitHub UI Setup

1. **AWS GitHub OIDC Provider & Role** (see [github-oidc-cicd-setup.md](file:///vagrant/EduCloud/docs/github-oidc-cicd-setup.md)):
   - OIDC provider: `https://token.actions.githubusercontent.com`
   - IAM role: `arn:aws:iam::165772574557:role/educloud-github-actions-eks-role`
   - Trust policy `sub` claims matching `CloudCampus` (`repo:vinodkorakoppula/CloudCampus:*`).
   - Attached policy `EduCloudStage1TerraformCICD` including:
     - S3 remote state access (`vault-jenkins-ingretration-25-07-2025/educloud/*`)
     - EC2/VPC/VPC Endpoint (`ec2:DeleteVpcEndpoints` plural) & EIP permissions
     - `eks:*` + scoped IAM roles (`educloud-eks-lab-*`) & cluster OIDC providers
     - CloudWatch Logs & KMS (`kms:PutKeyPolicy`, `kms:CreateKey`, ECR CMK permissions)
     - Amazon ECR (`ecr:GetAuthorizationToken`, `ecr:*` on `repository/educloud/*`)

2. **GitHub Repository Settings** (see [github-ui-configuration-guide.md](file:///vagrant/EduCloud/docs/github-ui-configuration-guide.md)):
   - **Repository Secret**:
     - `AWS_ROLE_ARN` = `arn:aws:iam::165772574557:role/educloud-github-actions-eks-role`
   - **Repository Variables**:
     - `AWS_OIDC_ENABLED` = `true`
     - `AWS_REGION` = `us-east-2`
     - `EKS_CLUSTER_NAME` = `educloud-eks-lab`
     - `K8S_NAMESPACE` = `educloud`
     - `ADMIN_PRINCIPAL_ARNS` = `arn:aws:iam::165772574557:user/git-user,arn:aws:iam::165772574557:role/educloud-github-actions-eks-role`
     - `ENABLE_EBS_CSI_DRIVER` = `true`
     - `GRYPE_SEVERITY_CUTOFF` = `critical`
     - `ENABLE_ATTESTATIONS` = `false`
   - **GitHub Environments**:
     - `infrastructure-plan`
     - `infrastructure-apply` (add Required Reviewers)
     - `educloud-eks` (add Required Reviewers + Environment secrets: `EDUCLOUD_PGUSER`, `EDUCLOUD_PGPASSWORD`, `EDUCLOUD_JWT_SECRET`)

---

## Phase 1 — Create & Register the Self-Hosted EC2 Runner

All 6 workflows under `.github/workflows/` use `runs-on: ${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}`.
- Leave `RUNNER_LABEL` unset to use GitHub-hosted `ubuntu-latest`.
- To run all jobs on your own EC2 runner in the `us-east-2` default VPC (key pair `educloud`, pre-configured in [infra/github-runner/](file:///vagrant/EduCloud/infra/github-runner/README.md)):

1. **Ensure VM clock & AWS permissions (`git-user`) are valid**:
   - On Vagrant VMs, sync clock if needed before running AWS/Terraform commands (`AuthFailure` indicates clock skew > 5 min).
   - Ensure `git-user` has `EduCloudStage1TerraformCICD` + `EduCloudEC2RunnerCreateDelete`.
2. **Deploy the EC2 runner**:
   ```bash
   cd /vagrant/EduCloud/infra/github-runner
   cp -n terraform.tfvars.example terraform.tfvars
   terraform init
   terraform apply
   ```
   Wait ~2–4 minutes for bootstrap (`/var/log/educloud-runner-bootstrap.log`) to install Docker Engine, Buildx, Compose v2, AWS CLI v2, `kubectl`, 4 GiB swap, and `/opt/actions-runner`.
3. **Register the runner with GitHub**:
   - In GitHub: **`CloudCampus` → Settings → Actions → Runners → New self-hosted runner → Linux x64** → copy the `--token`.
   - Connect via SSM Session Manager (or SSH if `ssh_ingress_cidr` is configured) and run:
     ```bash
     aws ssm start-session --region us-east-2 --target "$(terraform output -raw runner_instance_id)"
     # Inside the EC2 shell:
     sudo /opt/actions-runner/register-runner.sh "<PASTE_TOKEN_HERE>"
     ```
   - Verify **`educloud-ec2-runner`** is **Idle** (green) in GitHub UI.
4. **Push latest code & enable the runner variable**:
   ```bash
   cd /vagrant/EduCloud
   git add -A
   git commit -m "Add EC2 runner stack, ECR config, and end-to-end docs"
   git push origin main
   ```
   In GitHub **Settings → Secrets and variables → Actions → Variables**, create:
   - `RUNNER_LABEL` = `educloud` (delete this variable anytime to switch back to `ubuntu-latest`).

---

## Phase 2 — Provision EKS Cluster & ECR Repositories (Stage 1 Pipelines)

Run the Stage 1 infrastructure workflows in order:

1. **Infra Pipeline A — PR Validation & Governance** ([infra-pr-validation.yml](file:///vagrant/EduCloud/.github/workflows/infra-pr-validation.yml))
   - Runs automatically on PRs touching `infra/terraform/**` or `policies/terraform/**`.
   - Executes `terraform fmt`/`validate`, `tflint`, Gitleaks, Checkov, OPA HCL source checks, and Infracost.
2. **Infra Pipeline B — Terraform Plan & Policy Review** ([infra-plan.yml](file:///vagrant/EduCloud/.github/workflows/infra-plan.yml))
   - Runs automatically on pushes to `main` touching `infra/terraform/**`, or manually via **Run workflow**.
   - Runs `terraform plan`, OPA/Conftest plan checks, and Checkov plan checks using S3 state `educloud/stage-1/terraform.tfstate`.
3. **Infra Pipeline C — Controlled Apply** ([infra-apply.yml](file:///vagrant/EduCloud/.github/workflows/infra-apply.yml))
   - Run manually via **Actions → Infra Pipeline C → Run workflow** with `action=apply`, `aws_region=us-east-2`.
   - Approve the `infrastructure-apply` environment gate.
   - Provisions VPC (`10.20.0.0/16`), NAT Gateway, KMS key, EKS `1.36` cluster (`educloud-eks-lab`), 3 `t3.medium` private worker nodes, EBS CSI Driver add-on, EKS Access Entries, and 8 encrypted ECR repositories (`educloud/*`).
4. **Infra Pipeline D — Post-Provision Security & EKS Validation** ([infra-post-provision-prowler.yml](file:///vagrant/EduCloud/.github/workflows/infra-post-provision-prowler.yml))
   - Triggered automatically by Pipeline C on `apply`.
   - Runs Prowler security checks (`eks`, `ec2`, `vpc`, `iam`, `kms`, `logs`) and verifies 3 `Ready` nodes across `>= 2` Availability Zones.

---

## Phase 3 — Verify Cluster Prerequisites Before App Deploy

From a terminal with `kubectl` configured (`aws eks update-kubeconfig --region us-east-2 --name educloud-eks-lab`):

1. **Confirm nodes & EBS CSI Driver**:
   ```bash
   kubectl get nodes -o wide
   kubectl get pods -n kube-system | grep ebs-csi
   ```
2. **Install AWS Load Balancer Controller** (required by `k8s/base/ingress.yaml`, `ingressClassName: alb`):
   - Follow [stage-3-eks-deployment-guide.md](file:///vagrant/EduCloud/docs/stage-3-eks-deployment-guide.md#L45-L58) to create the IAM policy/IRSA service account and install `eks/aws-load-balancer-controller` into `kube-system`.
   - Verify the controller pod is `Running` (`kubectl get pods -n kube-system | grep aws-load-balancer-controller`).

---

## Phase 4 — Run the App Build, DevSecOps & EKS Deploy Pipeline

Trigger [educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml) (either automatically via push to `main` / `v*.*.*` tag, or manually via **Run workflow** with `publish_images=true`, `deploy_to_eks=true`, `run_k6_baseline=true`). See [app-pipeline-flow.md](file:///vagrant/EduCloud/docs/app-pipeline-flow.md) for the full stage diagram.

1. **Stage 1 (`checkout_meta`)**: Computes immutable tag `sha-<12chars>`.
2. **Stages 2–8 (Parallel Gates)**:
   - `unit_tests` (9-target matrix + coverage)
   - `sast_semgrep` (Semgrep CE)
   - `sca_dependencies` (OSV-Scanner + `npm audit`)
   - `secret_scan_gitleaks` (Gitleaks full history)
   - `filesystem_scan_grype` (Grype on `app/`)
   - `iac_scan_checkov` (Checkov on Terraform, Dockerfiles, and Kustomize manifests)
3. **Stage 9 (`build_app_artifacts`)**: Builds Vite frontend and stages clean artifacts.
4. **Stages 10–11 (`build_and_scan_images`)**: Locally builds all 8 service images, generates Syft SPDX SBOMs, runs OSV SBOM scan + Grype image CVE gate (`critical` cutoff) **before push**.
5. **Stage 12 (`publish_ecr`)**: Authenticates via OIDC, pushes all 8 images to Amazon ECR, writes `digests.json` (`@sha256:...`).
6. **Stage 13 (`dast_isolated_test`)**: Pulls the exact `@sha256` ECR digests, boots full `docker compose` test stack, checks health endpoints, runs **OWASP ZAP Baseline**, and tears down containers.
7. **Stage 14 (`deploy_eks`)**:
   - Pauses for `educloud-eks` environment approval.
   - Fetches EKS kubeconfig via OIDC (`aws eks update-kubeconfig`).
   - Creates namespace `educloud` and Secret `educloud-secrets`.
   - Pins exact `@sha256` digests in `k8s/overlays/eks/kustomization.yaml` and runs `kubectl apply -k k8s/overlays/eks`.
   - Waits for all 9 deployments (`postgres` + 8 services), polls the ALB Ingress URL, runs `app/tests/e2e/acceptance.test.mjs`, and executes `k6` baseline (`2m`, `5` VUs).

---

## Phase 5 — Stage 4 Controlled EKS Upgrade (Optional Lab Phase)

Run [stage4-eks-upgrade.yml](file:///vagrant/EduCloud/.github/workflows/stage4-eks-upgrade.yml) via **workflow_dispatch** across the 4 phases (`target_kubernetes_version=1.37`):
1. `precheck`
2. `upgrade-control-plane-and-addons`
3. `upgrade-nodegroup`
4. `postcheck`

See [stage-4-eks-upgrade-guide.md](file:///vagrant/EduCloud/docs/stage-4-eks-upgrade-guide.md).

---

## Phase 6 — Clean Teardown (Stop All AWS Charges)

1. **Delete Kubernetes Ingress & Namespace first** (so the AWS Load Balancer Controller deletes the ALB and EBS CSI releases the `postgres-pvc` EBS volume cleanly):
   ```bash
   kubectl delete ingress educloud-ingress -n educloud --ignore-not-found
   kubectl delete namespace educloud --ignore-not-found
   ```
2. **Destroy Stage 1 Infrastructure & ECR**:
   - Run **Infra Pipeline C** (`infra-apply.yml`) with `action=destroy` and `confirm_destroy=DESTROY`.
3. **Destroy the Self-Hosted EC2 Runner**:
   - Switch `RUNNER_LABEL` back (or delete the GitHub Variable) first if destroying via GitHub, then from `/vagrant/EduCloud/infra/github-runner/`:
     ```bash
     cd /vagrant/EduCloud/infra/github-runner
     terraform destroy
     ```
