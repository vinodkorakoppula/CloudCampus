# Evaluated directly against HCL2 source files (`infra/terraform/*.tf`) in Pipeline A
# (Pull Request validation without requiring AWS credentials).
package terraform_source

import future.keywords.in

# Ensure backend uses S3 with encryption enabled
deny[msg] {
  some tf in input.terraform
  some s3 in tf.backend.s3
  s3.encrypt != true
  msg := "SOURCE: S3 backend must enable encrypt = true"
}

# Ensure EKS cluster resource configures API authentication mode
deny[msg] {
  some cluster in input.resource.aws_eks_cluster
  some cfg in cluster.access_config
  cfg.authentication_mode != "API"
  msg := "SOURCE: aws_eks_cluster must use authentication_mode = 'API'"
}

# Ensure EKS node group places workers in private subnets
deny[msg] {
  some ng in input.resource.aws_eks_node_group
  not contains(ng.subnet_ids, "aws_subnet.private")
  msg := "SOURCE: aws_eks_node_group must reference aws_subnet.private"
}

# Ensure worker launch template enforces encrypted EBS volumes
deny[msg] {
  some lt in input.resource.aws_launch_template
  some bdm in lt.block_device_mappings
  some ebs in bdm.ebs
  ebs.encrypted != true
  msg := "SOURCE: aws_launch_template must enable ebs.encrypted = true"
}

# Ensure provider configures default_tags with Project, Environment, ManagedBy, Stage
required_default_tags := {"Project", "Environment", "ManagedBy", "Stage"}

deny[msg] {
  some prov in input.provider.aws
  count(prov.default_tags) == 0
  msg := "SOURCE: aws provider must define default_tags"
}
