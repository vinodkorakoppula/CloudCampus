# EduCloud EC2 Self-Hosted GitHub Actions Runner

Provisioning files for an Ubuntu 24.04 EC2 self-hosted runner sized and pre-configured to run all 14 stages of [educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml) (plus the Infra / Stage 4 workflows if desired).

## Design Highlights
- **Independent lifecycle**: Uses its own Terraform root and isolated S3 state key (`educloud/github-runner/terraform.tfstate`), so tearing down Stage 1 EKS (`Infra Pipeline C destroy`) never deletes your runner.
- **Default VPC in `us-east-2` & restricted SSH (`educloud` key pair)**: Uses the existing default VPC (`use_default_vpc = true`) with key pair **`educloud`** attached and zero NAT Gateway cost; SSH port 22 stays closed unless you set `ssh_ingress_cidr = "<YOUR_IP>/32"`, or connect anytime via **AWS SSM Session Manager**.
- **Pre-installed CI/CD toolchain**: Docker Engine + Buildx + Compose v2, AWS CLI v2, `kubectl`, Python 3 + PyYAML, `jq`, `git`, `openssl`, 4 GiB swap headroom, daily Docker prune cron (`>48h`), and the latest GitHub Actions Runner agent under `/opt/actions-runner`.
- **Works with GitHub OIDC**: `publish_ecr`, `dast_isolated_test`, and `deploy_eks` continue to authenticate via `aws-actions/configure-aws-credentials` (`AWS_ROLE_ARN` + OIDC), so no long-lived AWS credentials sit on the instance.

---

## Sizing Note
- **`t3.large` (default — 2 vCPU, 8 GiB RAM, 50 GiB `gp3`)**: Recommended so Stage 13 (`docker compose` with 9 containers + OWASP ZAP JVM) and Grype image scans run without memory pressure or CPU credit throttling.
- **`t2.medium` / `t3.medium` (4 GiB RAM)**: Supported for budget testing by overriding `instance_type = "t2.medium"` (boot script creates a 4 GiB `/swapfile` automatically).

---

## Step 1 (Optional) — Store GitHub PAT in SSM for Automatic Registration
If you want the EC2 instance to register with GitHub automatically at first boot (with no secrets in Terraform state):
1. Create a fine-grained GitHub PAT scoped **only** to `CloudCampus` with permission **Repository → Administration: Read and write**.
2. Store it in AWS SSM Parameter Store (`us-east-2`):
   ```bash
   aws ssm put-parameter \
     --region us-east-2 \
     --name "/educloud/github-runner/github-pat" \
     --type "SecureString" \
     --value "<YOUR_GITHUB_PAT>"
   ```
*(Skip this if you prefer manual one-time registration via SSM Session Manager after `apply`.)*

---

## Step 2 — Provision the EC2 Runner
```bash
cd /vagrant/EduCloud/infra/github-runner
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```

### If You Skipped Step 1 (Manual Registration via SSM Session Manager)
1. In GitHub UI: **`CloudCampus` → Settings → Actions → Runners → New self-hosted runner → Linux x64**, and copy the temporary `--token` from the `./config.sh` command.
2. Connect to the EC2 runner via **SSM Session Manager** (or SSH using `educloud.pem` if `ssh_ingress_cidr` is set):
   ```bash
   terraform output -raw ssm_connect_command
   # OR, if ssh_ingress_cidr was configured:
   terraform output -raw ssh_connect_command

   # Once connected, register the runner:
   sudo /opt/actions-runner/register-runner.sh "<PASTE_TOKEN_HERE>"
   ```
3. Confirm **`educloud-ec2-runner`** shows **Idle** (green) under **Settings → Actions → Runners**.

*(Wait ~2–4 minutes after `terraform apply` for cloud-init bootstrap to finish installing Docker and the runner agent.)*

---

## Step 3 — Switch Workflows to the Self-Hosted Runner
All 6 workflows under `.github/workflows/` use:

```yaml
runs-on: ${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}
```

- While `RUNNER_LABEL` is unset, jobs run on GitHub-hosted `ubuntu-latest`.
- Once **`educloud-ec2-runner`** is **Idle**, go to **Settings → Secrets and variables → Actions → Variables** and create:
  - Name: **`RUNNER_LABEL`**
  - Value: **`educloud`** (or **`self-hosted`**)

All jobs in [educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml) and the infrastructure workflows will then run on your EC2 self-hosted runner automatically (delete `RUNNER_LABEL` anytime to switch back to `ubuntu-latest`).

*(Never attach a self-hosted runner to an untrusted public repository where external forks can open PRs.)*

---

## Step 4 — Cleanup When Done
```bash
cd /vagrant/EduCloud/infra/github-runner
terraform destroy
```
If you created the SSM parameter, optionally delete it too:
```bash
aws ssm delete-parameter --region us-east-2 --name "/educloud/github-runner/github-pat"
```
