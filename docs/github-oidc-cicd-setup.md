# GitHub Actions OIDC & CI/CD Setup Guide (`vinodkorakoppula/CloudCampus`)

This guide walks through configuring passwordless **GitHub Actions OIDC authentication** from `https://github.com/vinodkorakoppula/CloudCampus` to AWS account `165772574557`, setting the required GitHub secrets/variables, and protecting `apply` / `destroy` / `deploy` runs with GitHub Environments.

---

## Prerequisites

- AWS account `165772574557` (confirmed via `aws sts get-caller-identity`)
- Verified S3 remote state bucket: `vault-jenkins-ingretration-25-07-2025` (`us-east-1`, versioning enabled)
- GitHub repository: `vinodkorakoppula/CloudCampus`

---

## Step 1 — Create the GitHub OIDC Provider in AWS IAM

Checked on `165772574557`: `token.actions.githubusercontent.com` is not created yet. Create it once per AWS account.

### Option A: AWS CLI
```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1 1c58a3a8518e8759bf075b76b750d4f2df264fcd
```

Verify:
```bash
aws iam list-open-id-connect-providers --output table
```

### Option B: AWS Console
1. Open **IAM → Identity providers → Add provider**.
2. Choose **OpenID Connect**.
3. **Provider URL**: `https://token.actions.githubusercontent.com`
4. **Audience**: `sts.amazonaws.com`
5. Click **Add provider**.

---

## Step 2 — Create the IAM Role Trust Policy

Save the following JSON as `/tmp/github-oidc-trust.json`.

This trust policy restricts assumption to **only** `vinodkorakoppula/CloudCampus` (`main` branch, pull requests, and protected environments `infrastructure-plan`, `infrastructure-apply`, and `educloud-eks`):

```bash
cat <<'EOF' > /tmp/github-oidc-trust.json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::165772574557:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": [
            "repo:vinodkorakoppula@331689440/CloudCampus@1499326193:*",
            "repo:vinodkorakoppula/CloudCampus:*"
          ]
        }
      }
    }
  ]
}
EOF
```

> **Security Note:** Never use `"repo:*/*"` in the `sub` condition—always scope to your exact `vinodkorakoppula/CloudCampus` repository.

---

## Step 3 — Create a Least-Privilege IAM Permissions Policy

Save `/tmp/educloud-stage1-cicd-policy.json` with permissions scoped to:
1. S3 remote state and native lockfiles under `educloud/*` in `vault-jenkins-ingretration-25-07-2025`
2. VPC/EC2, EKS cluster/nodegroup/addons, CloudWatch Logs (`/aws/eks/educloud-eks-lab*`), KMS, and `educloud-eks-lab-*` IAM roles/OIDC provider

```bash
cat <<'EOF' > /tmp/educloud-stage1-cicd-policy.json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "TerraformRemoteStateBucket",
      "Effect": "Allow",
      "Action": [
        "s3:ListBucket"
      ],
      "Resource": "arn:aws:s3:::vault-jenkins-ingretration-25-07-2025",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "educloud/*"
          ]
        }
      }
    },
    {
      "Sid": "TerraformRemoteStateObjectsAndLockfile",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject"
      ],
      "Resource": "arn:aws:s3:::vault-jenkins-ingretration-25-07-2025/educloud/*"
    },
    {
      "Sid": "VPCAndNetworkingForEKS",
      "Effect": "Allow",
      "Action": [
        "ec2:Describe*",
        "ec2:CreateVpc",
        "ec2:DeleteVpc",
        "ec2:ModifyVpcAttribute",
        "ec2:CreateSubnet",
        "ec2:DeleteSubnet",
        "ec2:ModifySubnetAttribute",
        "ec2:CreateInternetGateway",
        "ec2:DeleteInternetGateway",
        "ec2:AttachInternetGateway",
        "ec2:DetachInternetGateway",
        "ec2:AllocateAddress",
        "ec2:AssociateAddress",
        "ec2:DisassociateAddress",
        "ec2:ReleaseAddress",
        "ec2:CreateNatGateway",
        "ec2:DeleteNatGateway",
        "ec2:CreateRouteTable",
        "ec2:DeleteRouteTable",
        "ec2:CreateRoute",
        "ec2:DeleteRoute",
        "ec2:ReplaceRoute",
        "ec2:AssociateRouteTable",
        "ec2:DisassociateRouteTable",
        "ec2:CreateSecurityGroup",
        "ec2:DeleteSecurityGroup",
        "ec2:AuthorizeSecurityGroupIngress",
        "ec2:AuthorizeSecurityGroupEgress",
        "ec2:RevokeSecurityGroupIngress",
        "ec2:RevokeSecurityGroupEgress",
        "ec2:CreateTags",
        "ec2:DeleteTags",
        "ec2:CreateLaunchTemplate",
        "ec2:DeleteLaunchTemplate",
        "ec2:CreateLaunchTemplateVersion",
        "ec2:DeleteLaunchTemplateVersions",
        "ec2:RunInstances",
        "ec2:TerminateInstances",
        "ec2:CreateVpcEndpoint",
        "ec2:DeleteVpcEndpoints",
        "ec2:ModifyVpcEndpoint",
        "ec2:CreateSnapshot"
      ],
      "Resource": "*"
    },
    {
      "Sid": "EKSClusterAndNodeGroupManagement",
      "Effect": "Allow",
      "Action": [
        "eks:*"
      ],
      "Resource": "*"
    },
    {
      "Sid": "EduCloudIAMRolesAndOIDC",
      "Effect": "Allow",
      "Action": [
        "iam:CreateRole",
        "iam:DeleteRole",
        "iam:GetRole",
        "iam:ListRolePolicies",
        "iam:ListAttachedRolePolicies",
        "iam:ListInstanceProfilesForRole",
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:PutRolePolicy",
        "iam:GetRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:TagRole",
        "iam:UntagRole",
        "iam:CreateServiceLinkedRole"
      ],
      "Resource": [
        "arn:aws:iam::165772574557:role/educloud-eks-lab-*",
        "arn:aws:iam::165772574557:role/aws-service-role/eks.amazonaws.com/*",
        "arn:aws:iam::165772574557:role/aws-service-role/eks-nodegroup.amazonaws.com/*"
      ]
    },
    {
      "Sid": "EduCloudEKSClusterOIDCProviders",
      "Effect": "Allow",
      "Action": [
        "iam:CreateOpenIDConnectProvider",
        "iam:DeleteOpenIDConnectProvider",
        "iam:GetOpenIDConnectProvider",
        "iam:TagOpenIDConnectProvider",
        "iam:UpdateOpenIDConnectProviderThumbprint"
      ],
      "Resource": "arn:aws:iam::165772574557:oidc-provider/oidc.eks.*"
    },
    {
      "Sid": "PassRoleToEKSAndEC2",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::165772574557:role/educloud-eks-lab-*",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": [
            "eks.amazonaws.com",
            "ec2.amazonaws.com"
          ]
        }
      }
    },
    {
      "Sid": "CloudWatchLogsAndKMSSecretsEncryption",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:DeleteLogGroup",
        "logs:DescribeLogGroups",
        "logs:PutRetentionPolicy",
        "logs:ListTagsForResource",
        "logs:TagResource",
        "logs:UntagResource",
        "kms:CreateKey",
        "kms:DescribeKey",
        "kms:GetKeyPolicy",
        "kms:PutKeyPolicy",
        "kms:GetKeyRotationStatus",
        "kms:EnableKeyRotation",
        "kms:ScheduleKeyDeletion",
        "kms:CancelKeyDeletion",
        "kms:EnableKey",
        "kms:DisableKey",
        "kms:CreateAlias",
        "kms:DeleteAlias",
        "kms:ListAliases",
        "kms:ListResourceTags",
        "kms:TagResource",
        "kms:UntagResource",
        "kms:CreateGrant",
        "kms:RetireGrant",
        "kms:Decrypt",
        "kms:GenerateDataKey*",
        "kms:ReEncrypt*"
      ],
      "Resource": "*"
    },
    {
      "Sid": "AmazonECRTerraformAndCICD",
      "Effect": "Allow",
      "Action": [
        "ecr:GetAuthorizationToken"
      ],
      "Resource": "*"
    },
    {
      "Sid": "AmazonECREduCloudRepositories",
      "Effect": "Allow",
      "Action": [
        "ecr:CreateRepository",
        "ecr:DeleteRepository",
        "ecr:DescribeRepositories",
        "ecr:TagResource",
        "ecr:UntagResource",
        "ecr:ListTagsForResource",
        "ecr:PutLifecyclePolicy",
        "ecr:GetLifecyclePolicy",
        "ecr:DeleteLifecyclePolicy",
        "ecr:BatchCheckLayerAvailability",
        "ecr:CompleteLayerUpload",
        "ecr:InitiateLayerUpload",
        "ecr:PutImage",
        "ecr:UploadLayerPart",
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer"
      ],
      "Resource": "arn:aws:ecr:*:165772574557:repository/educloud/*"
    }
  ]
}
EOF
```

---

## Step 4 — Create the IAM Role and Capture `AWS_ROLE_ARN`

1. Create the managed policy:
   ```bash
   POLICY_ARN=$(aws iam create-policy \
     --policy-name EduCloudStage1TerraformCICD \
     --policy-document file:///tmp/educloud-stage1-cicd-policy.json \
     --query 'Policy.Arn' --output text)
   echo "POLICY_ARN=$POLICY_ARN"
   ```
2. Create the IAM role:
   ```bash
   ROLE_ARN=$(aws iam create-role \
     --role-name educloud-github-actions-eks-role \
     --assume-role-policy-document file:///tmp/github-oidc-trust.json \
     --description "Least-privilege GitHub Actions OIDC role for EduCloud Stage 1 Terraform" \
     --query 'Role.Arn' --output text)
   echo "AWS_ROLE_ARN=$ROLE_ARN"
   ```
3. Attach the policy to the role:
   ```bash
   aws iam attach-role-policy \
     --role-name educloud-github-actions-eks-role \
     --policy-arn "$POLICY_ARN"
   ```
4. Clean up temporary policy files from `/tmp`:
   ```bash
   rm -f /tmp/github-oidc-trust.json /tmp/educloud-stage1-cicd-policy.json
   ```

Copy the printed `AWS_ROLE_ARN` value (`arn:aws:iam::165772574557:role/educloud-github-actions-eks-role`) for Step 5.

---

## Step 5 — Configure GitHub Repository Secret, Variables & Environment

### 5.1 Repository Secret (`AWS_ROLE_ARN`)
**GitHub UI:**
1. Go to your repository on GitHub → **Settings** → **Secrets and variables** → **Actions** → **Secrets** tab.
2. Click **New repository secret**.
3. Name: `AWS_ROLE_ARN`
4. Secret: `arn:aws:iam::165772574557:role/educloud-github-actions-eks-role`
5. Click **Add secret**.

### 5.2 Repository Variables (`AWS_OIDC_ENABLED`, `AWS_REGION`)
**GitHub UI:**
1. Still under **Settings** → **Secrets and variables** → **Actions**, switch to the **Variables** tab.
2. Click **New repository variable** and create:
   - Name: `AWS_OIDC_ENABLED` | Value: `true`
   - Name: `AWS_REGION` | Value: `us-east-2` *(recommended; avoids the `us-east-1` 6/5 EIP limit)*

### 5.3 Protected Environment (`educloud-lab`)
**GitHub UI:**
1. Go to **Settings** → **Environments** → **New environment**.
2. Name: `educloud-lab` → click **Configure environment**.
3. Check **Required reviewers** and add your GitHub user (or team) as reviewer.
4. *(Recommended)* Under **Deployment branches and tags**, choose **Selected branches and tags** → add `main` so only `main` can run `apply` or `destroy`.
5. Click **Save protection rules**.

### Optional: Equivalent `gh` CLI Commands
If you use the GitHub CLI (`gh auth login` already authenticated):
```bash
REPO="vinodkorakoppula/CloudCampus"

gh secret set AWS_ROLE_ARN --repo "$REPO" \
  --body "arn:aws:iam::165772574557:role/educloud-github-actions-eks-role"

gh variable set AWS_OIDC_ENABLED --repo "$REPO" --body "true"
gh variable set AWS_REGION --repo "$REPO" --body "us-east-2"
```
*(Configure the `educloud-lab` environment's Required reviewers in the GitHub UI under **Settings → Environments**.)*

---

## Step 6 — Run & Verify the CI/CD Workflow

1. **Push `/vagrant/EduCloud` to GitHub** (`main` branch, ensuring `.gitignore` keeps `*.tfstate*`, `terraform.tfvars`, and `.terraform/` out of Git).
2. **Test `validate` + `plan`**:
   - Open a pull request modifying a file in `infra/terraform/**`, **or** go to **Actions → Stage 1 - EduCloud EKS Terraform CI/CD → Run workflow** with `action = plan` and `aws_region = us-east-2`.
   - Confirm `validate` and `plan` both succeed and review the plan summary + uploaded `stage1-tfplan-<run_id>` artifact.
3. **Run `apply` (with manual approval)**:
   - Trigger **Run workflow** with `action = apply` and `aws_region = us-east-2`.
   - Approve the pending deployment in the **`educloud-lab`** environment prompt.
   - Verify the **Post-Apply EKS Validation** step shows the cluster `ACTIVE` (`1.36`) and 3 `Ready` worker nodes.
4. **Teardown (`destroy`)**:
   - When done with a lab session, trigger **Run workflow** with `action = destroy`, approve in `educloud-lab`, and confirm all Stage 1 resources are removed cleanly.

---

## Troubleshooting

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| `Error: Not authorized to perform sts:AssumeRoleWithWebIdentity` | Repo owner/name or branch/env mismatch in trust policy `sub` | Verify `vinodkorakoppula/CloudCampus` casing in the role trust policy matches GitHub exactly |
| `AccessDenied` on `*.tflock` in S3 | Missing `s3:DeleteObject` or wrong bucket prefix in IAM policy | Ensure `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` cover `vault-jenkins-ingretration-25-07-2025/educloud/*` |
| `plan` job skipped on PR | `AWS_OIDC_ENABLED` variable is not set to `true` | Set repository variable `AWS_OIDC_ENABLED = true` |
| `apply_or_destroy` fails on `backend "s3"` check | `backend.tf` missing active S3 backend | Already configured in `infra/terraform/backend.tf` — ensure that file is pushed to GitHub |
