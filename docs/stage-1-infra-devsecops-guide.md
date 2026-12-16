# Stage 1 — Enterprise Infrastructure DevSecOps CI/CD Guide

## 1. Pipeline Architecture (Pipelines A–D)

```mermaid
flowchart TD
    PR["Pull Request -> main"] --> PA["Pipeline A: PR Validation\n(fmt, init, validate, TFLint, Gitleaks, Checkov, Conftest HCL2, Infracost)"]
    Merge["Push to main / Manual"] --> PB["Pipeline B: Terraform Plan\n(OIDC Plan Role -> tfplan.json -> OPA Conftest + Checkov -> Scrub plan JSON)"]
    PB -->|"Manual Dispatch + infrastructure-apply Approval"| PC["Pipeline C: Terraform Apply\n(OIDC Apply Role -> Fresh Plan + OPA Gate -> Apply -> Non-sensitive Outputs)"]
    PC --> PD["Pipeline D: Post-Provision Assessment\n(OIDC Read-Only Role -> Prowler + EKS/3-Node/AZ/Add-on Checks)"]
```

### Toolchain & Policy Scope
| Tool | Stage | What It Evaluates | External Account Needed? |
| :--- | :--- | :--- | :--- |
| **Terraform (`1.17.3`)** | A, B, C | `fmt -check`, `init`, `validate`, `plan`, `apply` | AWS OIDC (B & C) |
| **TFLint (`v0.54.0`)** | A | `.tflint.hcl` Terraform + AWS provider rules | No |
| **Gitleaks (`v8.21.2`)** | A | `.gitleaks.toml` across working tree & git history | No |
| **Checkov (`3.2.330`)** | A, B | `.checkov.yaml` against HCL2 source (A) and `tfplan.json` (B) | No |
| **OPA / Conftest (`v0.56.0`)** | A, B, C | `source_checks.rego` on HCL2 (A); `security.rego`, `networking.rego`, `tagging.rego` on `tfplan.json` (B & C) | No |
| **Infracost** | A | Cost breakdown & PR comment (`INFRACOST_ENABLED=true`) | Optional free token from `app.infracost.io` |
| **Prowler (`4.5.2`)** | D | Live AWS posture (`eks`, `ec2`, `vpc`, `iam`, `kms`, `logs`) | AWS Read-Only OIDC |

### Why Some OPA Policies Target HCL2 Source vs. `tfplan.json`
- **`source_checks.rego` (`namespace: terraform_source`)** runs in Pipeline A without AWS credentials—checking backend `encrypt = true`, `authentication_mode = "API"`, private subnet references, launch template encryption, and `default_tags`.
- **`security.rego`, `networking.rego`, `tagging.rego` (`namespace: main`)** run in Pipelines B and C against resolved **`tfplan.json`**—verifying computed `tags_all`, resolved `encryption_config`, resolved `metadata_options.http_tokens = "required"`, security group CIDR blocks, and IAM policy JSON before `terraform apply` executes.

---

## 2. Separate Least-Privilege GitHub OIDC Roles

For strict separation of duties, configure three OIDC roles (or reuse `AWS_ROLE_ARN` as a fallback during initial lab setup):

1. **`educloud-tf-plan-role` (`AWS_ROLE_PLAN_ARN`)**:
   - Trust condition: `environment:infrastructure-plan` or `ref:refs/heads/main`.
   - Permissions: ReadOnlyAccess / `Describe*` + S3 read + `.tflock` (`s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on `vault-jenkins-ingretration-25-07-2025/educloud/*`) — **cannot** create/modify/destroy AWS infrastructure.
2. **`educloud-tf-apply-role` (`AWS_ROLE_APPLY_ARN`)**:
   - Trust condition: `environment:infrastructure-apply` ONLY.
   - Permissions: Scoped Stage 1 VPC/EKS/IAM/KMS/Logs + S3 state permissions (from [github-oidc-cicd-setup.md](file:///vagrant/EduCloud/docs/github-oidc-cicd-setup.md)).
3. **`educloud-prowler-readonly-role` (`AWS_ROLE_PROWLER_ARN`)**:
   - Trust condition: `ref:refs/heads/main` or `environment:infrastructure-apply`.
   - Permissions: AWS managed `SecurityAudit` + `ViewOnlyAccess` + `eks:DescribeCluster` / `eks:ListAddons` / `eks:DescribeNodegroup` (zero write permissions!).

---

## 3. Remote State Security & Recovery

- **Backend**: `vault-jenkins-ingretration-25-07-2025` (`us-east-1`), key `educloud/stage-1/terraform.tfstate`, `encrypt = true`, `use_lockfile = true` (Terraform `>= 1.10` native S3 lockfile — no DynamoDB table required).
- **Artifact hygiene**: `tfplan.json` and `stage1.tfplan` are explicitly deleted (`rm -f tfplan.json stage1.tfplan`) before uploading reports so sensitive values never leak into GitHub Artifacts.
- **State Recovery**: Because versioning is enabled on `vault-jenkins-ingretration-25-07-2025`, recover a corrupted state via:
  ```bash
  aws s3api list-object-versions --bucket vault-jenkins-ingretration-25-07-2025 --prefix educloud/stage-1/terraform.tfstate
  aws s3api get-object --bucket vault-jenkins-ingretration-25-07-2025 --key educloud/stage-1/terraform.tfstate --version-id <VERSION_ID> recovered.tfstate
  ```

---

## 4. Security Gates, Exception Format & Troubleshooting

- **Blocking Gates**: `terraform fmt/validate`, TFLint errors, Gitleaks secrets, Checkov findings, and OPA/Conftest `deny` rules block promotion.
- **Exception Template** (add to `.checkov.yaml` or Rego allowlist only with PR approval):
  - **Finding ID**: e.g., `CKV_AWS_38`
  - **Resource**: `aws_eks_cluster.this`
  - **Justification**: Lab workstation accesses public EKS endpoint over dynamic ISP IP (mitigated with API auth + OIDC + short-lived tokens)
  - **Risk Owner**: Platform Lab Owner
  - **Remediation Plan**: Lock `cluster_endpoint_public_access_cidrs` to static VPN/bastion `/32`
  - **Expiry Date**: `2027-03-01`

### Troubleshooting
- **OPA denies `tagging.rego` on a resource**: Ensure `provider "aws"` `default_tags` includes `Project`, `Environment`, `ManagedBy`, `Stage`.
- **Prowler exits with code `3`**: Exit code `3` means Prowler ran successfully and reported security findings (`FAIL` checks in `prowler-reports/`); inspect the HTML/CSV/ASFF artifacts and prioritize fixes.
- **Safe Teardown**: Trigger `Infra Pipeline C - Controlled Apply & Provisioning` with `action = destroy` and `confirm_destroy = DESTROY` (requires `infrastructure-apply` reviewer approval). Never auto-destroy after deployment.
