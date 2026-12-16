# Stage 1 — EduCloud AWS Infrastructure & Amazon EKS Guide

## 1. Proposed Architecture

Stage 1 provisions an isolated, production-minded AWS networking foundation and an Amazon EKS cluster with three worker nodes spread across two Availability Zones. No application code or workloads are deployed in this stage.

```mermaid
flowchart TB
    Admin["Administrator Workstation (kubectl / AWS CLI)"] -->|HTTPS 443| EKSAPI["Amazon EKS Control Plane (v1.36, API Access Mode)"]
    subgraph VPC["Dedicated VPC (10.20.0.0/16)"]
        IGW["Internet Gateway"]
        subgraph AZ1["Availability Zone A"]
            Pub1["Public Subnet (10.20.1.0/24)"]
            NAT["NAT Gateway + EIP (single_nat_gateway=true)"]
            Priv1["Private Subnet (10.20.11.0/24)"]
            Node1["Worker Node 1 (t3.medium, AL2023)"]
            Node2["Worker Node 2 (t3.medium, AL2023)"]
        end
        subgraph AZ2["Availability Zone B"]
            Pub2["Public Subnet (10.20.2.0/24)"]
            Priv2["Private Subnet (10.20.12.0/24)"]
            Node3["Worker Node 3 (t3.medium, AL2023)"]
        end
    end

    IGW --> Pub1
    IGW --> Pub2
    Pub1 --> NAT
    Priv1 -->|0.0.0.0/0| NAT
    Priv2 -->|0.0.0.0/0| NAT
    EKSAPI -.->|ENI| Priv1
    EKSAPI -.->|ENI| Priv2
```

### Key Design Decisions
- **Kubernetes Version (`1.36`)**: Released on Amazon EKS on June 2, 2026, with Standard Support through **August 2, 2027** (avoiding Extended Support charges of $0.60/cluster-hour). Choosing `1.36` leaves a clean single-minor-version upgrade path to `1.37` (Standard Support through December 1, 2027) in Stage 4.
- **Private Worker Subnets + Single NAT Gateway**: All three worker nodes run in private subnets with no public IPs (`map_public_ip_on_launch = false`). Outbound traffic (pulling container images, AWS API calls) routes through a single NAT Gateway by default (`single_nat_gateway = true`) to save ~$32/month in lab costs; setting `single_nat_gateway = false` deploys one NAT Gateway per AZ.
- **EKS Access Management (`authentication_mode = "API"`)**: Uses native EKS Access Entries (`aws_eks_access_entry` + `AmazonEKSClusterAdminPolicy`) instead of the legacy `aws-auth` ConfigMap. The IAM principal running `terraform apply` receives admin permissions via `bootstrap_cluster_creator_admin_permissions = true`.
- **Least-Privilege IAM & IRSA**:
  - `AmazonEKS_CNI_Policy` is **not** attached to the EC2 node IAM role; instead, `vpc-cni` uses a dedicated IRSA role bound to `kube-system:aws-node`.
  - Nodes receive `AmazonEKSWorkerNodePolicy`, `AmazonEC2ContainerRegistryReadOnly`, and `AmazonSSMManagedInstanceCore` (enabling private SSM access without SSH keys or a bastion host).
- **Instance Sizing (`3 × t3.medium`)**: Each `t3.medium` (2 vCPU, 4 GiB RAM) supports up to 17 pods under default AWS VPC CNI limits (3 ENIs × 6 IPs). Across 3 nodes (51 pod IPs total), the planned Stage 3 footprint (~21 app pods + ~6 non-hostNetwork system pods) fits comfortably—even during a one-node-at-a-time drain (2 remaining nodes = 34 pod IPs).
- **Node Group Scaling (`min=2, desired=3, max=4`, `max_unavailable=1`)**:
  - `desired=3` distributes workloads across 2 AZs.
  - `max_unavailable=1` enforces rolling updates one node at a time during Stage 4 maintenance.
  - `max=4` gives +1 surge headroom if needed; `min=2` preserves multi-node scheduling.
- **Add-ons (`vpc-cni`, `kube-proxy`, `coredns`, `eks-pod-identity-agent`)**: Resolved via `data.aws_eks_addon_version` (`most_recent = true`) for the exact cluster Kubernetes version. `coredns` depends on `aws_eks_node_group.main` so Terraform waits for worker nodes before marking CoreDNS active. `aws-ebs-csi-driver` is gated behind `enable_ebs_csi_driver = false` in Stage 1 and can be enabled in Stage 3 for PostgreSQL PVCs.

---

## 2. Prerequisites, Permissions & Quotas

### Workstation Tools
- **Terraform** `>= 1.6.0`
- **AWS CLI v2** (authenticated to your target AWS account)
- **kubectl** (matching Kubernetes `1.36`, within ±1 minor version)

### Required AWS IAM Permissions (Deployer Principal)
The IAM user/role executing Terraform needs scoped permissions for:
- `ec2:*` (VPC, Subnets, IGW, NAT Gateway, EIP, Route Tables, Security Groups, DescribeAvailabilityZones)
- `eks:*` (Create/Describe/Update/Delete Cluster, Nodegroup, Addon, AccessEntry, AccessPolicyAssociation)
- `iam:*` scoped to `${cluster_name}-*` roles, OIDC provider, and policy attachments (`PassRole` restricted to `eks.amazonaws.com` and `ec2.amazonaws.com`)
- `kms:*` (if `enable_secrets_encryption = true`)
- `logs:*` (for `/aws/eks/${cluster_name}/cluster`)

### Region & Service Quotas
- Default region assumption: `us-east-1` (configurable via `var.aws_region`).
- Ensure your account has headroom for:
  - **VPCs**: +1 VPC (default quota: 5/region)
  - **Elastic IPs**: +1 EIP (or +2 if `single_nat_gateway = false`; default quota: 5/region)
  - **Running On-Demand Standard vCPUs**: at least 8 vCPUs (3 × `t3.medium` = 6 vCPUs, plus +2 vCPUs for surge/max=4)

---

## 3. Terraform Repository Structure

```text
/vagrant/EduCloud/
├── .gitignore
├── docs/
│   └── stage-1-infrastructure-guide.md
└── infra/terraform/
    ├── versions.tf               # Terraform >= 1.6.0, AWS & TLS provider constraints
    ├── provider.tf               # AWS provider & default tags
    ├── backend.tf                # Local state default + commented S3 remote state example
    ├── variables.tf              # Parameterized inputs with validation rules
    ├── networking.tf             # VPC, IGW, 2x public/private subnets, NAT GW, route tables
    ├── iam.tf                    # Cluster role, Node role, VPC-CNI IRSA, optional EBS-CSI IRSA
    ├── eks.tf                    # KMS key, CloudWatch Log Group, EKS Cluster, OIDC, Access Entries
    ├── node_groups.tf            # Managed Node Group (AL2023, 3x t3.medium in private subnets)
    ├── addons.tf                 # Compatible EKS add-ons resolved for cluster version
    ├── outputs.tf                # Cluster, network, IAM, add-on, and kubectl outputs
    └── terraform.tfvars.example  # Sample variable overrides (no secrets)
```

### State Safety
- Local state is used by default so no shared S3 bucket or DynamoDB table is created without explicit confirmation.
- `*.tfstate*` and `*.tfvars` are excluded via `.gitignore`.
- Before team/shared use, uncomment the `backend "s3"` block in `backend.tf` pointing to a pre-approved, encrypted, versioned S3 bucket (`use_lockfile = true` on Terraform >= 1.10).

---

## 4. Expected Cost Breakdown (Approximate `us-east-1` On-Demand)

| Resource | Configuration | Est. Hourly | Est. Monthly (730h) |
| :--- | :--- | :--- | :--- |
| EKS Control Plane | 1 cluster (Standard Support `1.36`) | $0.10 | ~$73.00 |
| EC2 Worker Nodes | 3 × `t3.medium` (On-Demand) | ~$0.1248 | ~$91.10 |
| EBS Root Volumes | 3 × 30 GiB `gp3` | — | ~$7.20 |
| NAT Gateway | 1 × NAT Gateway + data processing | $0.045 + data | ~$32.85 + data |
| KMS Key | 1 × Customer Managed Key (optional) | — | ~$1.00 |
| CloudWatch Logs | 7-day retention (`api/audit/authenticator`) | usage-based | ~$1.00–$5.00 |
| **Total (if left running 24/7)** | | **~$0.27/hr** | **~$206–$210/mo** |

> **Cost-Saving Tip:** Tear down the lab (`terraform destroy`) between sessions when not actively running Stages 1, 3, or 4, or scale `node_desired_size = 0` (`node_min_size = 0`) temporarily if pausing without destroying the cluster (note: the EKS control plane and NAT Gateway continue to bill hourly until destroyed).

---

## 5. Provisioning Instructions

1. **Configure variables**:
   ```bash
   cd /vagrant/EduCloud/infra/terraform
   cp terraform.tfvars.example terraform.tfvars
   # Recommended: set cluster_endpoint_public_access_cidrs = ["<YOUR_PUBLIC_IP>/32"]
   ```
2. **Verify AWS identity and EKS version availability**:
   ```bash
   aws sts get-caller-identity
   aws eks describe-addon-versions --kubernetes-version 1.36 --addon-name vpc-cni --query 'addons[0].addonVersions[0].addonVersion'
   ```
3. **Initialize, format, validate, and plan**:
   ```bash
   terraform init
   terraform fmt -check -recursive
   terraform validate
   terraform plan -out=stage1.tfplan
   ```
4. **Apply** (requires your explicit approval; provisioning takes ~12–18 minutes):
   ```bash
   terraform apply stage1.tfplan
   ```

---

## 6. Validation Checklist (Run After `terraform apply`)

1. **Configure `kubectl`**:
   ```bash
   eval "$(terraform output -raw configure_kubectl_command)"
   ```
2. **Verify EKS control plane status and version**:
   ```bash
   aws eks describe-cluster --name educloud-eks-lab --query 'cluster.{Status:status,Version:version,AuthMode:accessConfig.authenticationMode}' --output table
   ```
   Expected: `ACTIVE`, `1.36`, `API`.
3. **Verify 3 Ready worker nodes across ≥ 2 Availability Zones**:
   ```bash
   kubectl get nodes -o wide --label-columns=topology.kubernetes.io/zone,node.kubernetes.io/instance-type
   ```
   Expected: Exactly 3 nodes in `Ready` state, running `v1.36.x`, spread across 2 AZs, with private IPs in `10.20.11.0/24` and `10.20.12.0/24`.
4. **Verify system pods and add-on health**:
   ```bash
   kubectl get pods -n kube-system -o wide
   aws eks list-addons --cluster-name educloud-eks-lab --output table
   ```
   Expected: `coredns` (2/2 Running), `aws-node` (3/3 Running), `kube-proxy` (3/3 Running), `eks-pod-identity-agent` (3/3 Running).
5. **Verify node allocatable capacity**:
   ```bash
   kubectl describe nodes | grep -E 'Name:|Allocatable:|cpu:|memory:|pods:'
   ```

---

## 7. Troubleshooting

- **`coredns` stuck in `Pending` during `terraform apply`**: Verify worker nodes joined the cluster (`kubectl get nodes`) and private subnets have a valid route (`0.0.0.0/0`) to the NAT Gateway.
- **Worker nodes fail to join (`NodeCreationFailure`)**: Confirm `aws-node` (`vpc-cni`) IRSA role trust policy matches the cluster OIDC provider and private subnets have outbound internet/NAT access to AWS EKS/ECR endpoints.
- **`kubectl` unauthorized**: Verify your current `aws sts get-caller-identity` ARN matches the cluster creator or is listed in `admin_principal_arns`, and that `cluster_endpoint_public_access_cidrs` includes your public IP.

---

## 8. Safe Cleanup Instructions

When finished with the lab (after Stage 4, or between sessions):
1. Ensure any Kubernetes `LoadBalancer` Services or `Ingress` resources created in later stages are deleted first (`kubectl delete -n educloud ...`) so AWS-managed ALBs/NLBs do not block VPC deletion.
2. Destroy only Stage 1 Terraform-managed resources:
   ```bash
   cd /vagrant/EduCloud/infra/terraform
   terraform destroy
   ```
3. Confirm all resources (EKS cluster, node group, NAT Gateway, EIP, VPC, KMS key scheduled for deletion) are removed without touching any pre-existing shared account resources.

---

## 9. Stage 1 Infrastructure Completion Report (Current Status)

- **Workspace Status**: Terraform configuration and documentation created and reviewed.
- **Execution Status**: **Pending execution** — `terraform fmt -check`, `terraform init`, `terraform validate`, and `terraform plan` succeeded locally (`35 to add, 0 to change, 0 to destroy`); `us-east-1` hit a pre-existing `6/5` Elastic IP quota limit (`k8s-devopstools-50efa39874`), while `us-east-2` has clean headroom (`0` EIPs, `1` default VPC).
- **Next Gate**: Confirm target region / apply approval, run `terraform apply`, execute the validation commands in Section 6, and record observed outputs before proceeding to Prompt 2.

---

## 10. CI/CD with GitHub Actions

A GitHub Actions workflow is provided at `.github/workflows/stage1-terraform-eks.yml`:

- **`validate` job** (runs on every PR and push to `main` touching `infra/terraform/**`, no AWS credentials needed): runs `terraform fmt -check -recursive`, `terraform init -backend=false`, and `terraform validate`.
- **`plan` job** (runs on PRs or manual `workflow_dispatch` with `action=plan` when repository variable `AWS_OIDC_ENABLED=true`): authenticates via GitHub OIDC (`secrets.AWS_ROLE_ARN`), runs `terraform plan`, summarizes output in the job summary, and uploads `stage1.tfplan` as a workflow artifact.
- **`apply_or_destroy` job** (manual `workflow_dispatch` with `action=apply` or `destroy`, gated by the `educloud-lab` GitHub Environment): refuses to run if `backend "s3"` in `infra/terraform/backend.tf` is still commented out (preventing state loss on ephemeral runners), applies or destroys, and runs post-apply `aws eks` / `kubectl get nodes` validation.

### GitHub Setup Prerequisites
See the full step-by-step guide in [github-oidc-cicd-setup.md](file:///vagrant/EduCloud/docs/github-oidc-cicd-setup.md):
1. **Remote State**: Configured in `infra/terraform/backend.tf` (`vault-jenkins-ingretration-25-07-2025`, key `educloud/stage-1/terraform.tfstate`).
2. **AWS IAM OIDC Role**: Create the `token.actions.githubusercontent.com` OIDC provider and `educloud-github-actions-eks-role` scoped to your GitHub repo/environment.
3. **GitHub Settings**:
   - Secret: `AWS_ROLE_ARN` = ARN of your GitHub OIDC IAM role
   - Repository Variables: `AWS_OIDC_ENABLED` = `true`, `AWS_REGION` = `us-east-2` (or your chosen region)
   - Environment: `educloud-lab` with **Required reviewers** enabled before `apply` or `destroy` executes.

