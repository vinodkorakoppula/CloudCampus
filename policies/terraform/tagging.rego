# Evaluated against Terraform plan JSON (`tfplan.json`) in Pipeline B & C.
package main

import future.keywords.in

mandatory_tags := {"Project", "Environment", "ManagedBy", "Stage"}

taggable_types := {
  "aws_vpc",
  "aws_subnet",
  "aws_internet_gateway",
  "aws_nat_gateway",
  "aws_eip",
  "aws_route_table",
  "aws_vpc_endpoint",
  "aws_kms_key",
  "aws_cloudwatch_log_group",
  "aws_eks_cluster",
  "aws_eks_node_group",
  "aws_iam_role",
  "aws_iam_openid_connect_provider",
  "aws_launch_template",
}

deny[msg] {
  some r in planned_resources
  r.type in taggable_types
  tags := object.get(r.change.after, "tags_all", {})
  some req in mandatory_tags
  not tags[req]
  msg := sprintf("TAGGING: %s is missing mandatory tag '%s'", [r.address, req])
}
