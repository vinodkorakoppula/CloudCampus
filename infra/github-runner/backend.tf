# ==============================================================================
# Terraform Remote State Configuration (Amazon S3 + Native S3 Lockfile)
# ==============================================================================
# Uses an isolated key (`educloud/github-runner/terraform.tfstate`) in the
# shared state bucket so the runner lifecycle is independent of Stage 1 EKS
# cluster apply/destroy runs.

terraform {
  backend "s3" {
    bucket       = "vault-jenkins-ingretration-25-07-2025"
    key          = "educloud/github-runner/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}
