provider "aws" {
  region = var.aws_region

  default_tags {
    tags = merge(
      {
        Project     = var.project_name
        Environment = var.environment
        ManagedBy   = "Terraform"
        Stage       = "stage-1-infrastructure"
      },
      var.additional_tags
    )
  }
}
