locals {
  ecr_services = toset([
    "frontend",
    "api-gateway",
    "user-service",
    "course-service",
    "enrollment-service",
    "progress-service",
    "assessment-service",
    "notification-service",
  ])
}

resource "aws_ecr_repository" "educloud" {
  for_each = local.ecr_services

  name                 = "${var.project_name}/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = var.enable_secrets_encryption ? "KMS" : "AES256"
    kms_key         = var.enable_secrets_encryption ? aws_kms_key.eks_secrets[0].arn : null
  }

  tags = {
    Name    = "${var.project_name}-${each.key}-ecr"
    Service = each.key
  }
}

resource "aws_ecr_lifecycle_policy" "educloud" {
  for_each = aws_ecr_repository.educloud

  repository = each.value.name
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Retain last 10 tagged images to control storage costs"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 10
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}
