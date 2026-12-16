# ==============================================================================
# Terraform Remote State Configuration (Amazon S3 + Native S3 Lockfile)
# ==============================================================================
# Uses the pre-existing, versioned S3 bucket in us-east-1 with native S3
# lockfile locking (`use_lockfile = true`, supported in Terraform >= 1.10).
# A dedicated prefix (`educloud/stage-1/terraform.tfstate`) isolates this
# stage from any other state files in the bucket.

terraform {
  backend "s3" {
    bucket       = "vault-jenkins-ingretration-25-07-2025"
    key          = "educloud/stage-1/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}
