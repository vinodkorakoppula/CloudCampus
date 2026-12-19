provider "aws" {
  region = var.aws_region

  default_tags {
    tags = merge(
      {
        Project     = var.project_name
        Environment = var.environment
        ManagedBy   = "Terraform"
        Stage       = "cicd-self-hosted-runner"
      },
      var.additional_tags
    )
  }
}
