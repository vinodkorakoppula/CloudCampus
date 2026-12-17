# Evaluated against Terraform plan JSON (`tfplan.json`) in Pipeline B & C.
# Package: main
package main

import future.keywords.in

# Helper: planned changes that create or update a resource
planned_resources[r] {
  some r in input.resource_changes
  r.change.actions[_] in {"create", "update"}
}

ebs_is_encrypted(ebs) {
  ebs.encrypted == true
}

ebs_is_encrypted(ebs) {
  ebs.encrypted == "true"
}

# 1. Worker node Launch Template EBS volumes must be encrypted
deny[msg] {
  some r in planned_resources
  r.type == "aws_launch_template"
  some bdm in r.change.after.block_device_mappings
  some ebs in bdm.ebs
  not ebs_is_encrypted(ebs)
  msg := sprintf("SECURITY: %s must enable EBS encryption on block_device_mappings", [r.address])
}

# 2. Worker node Launch Template must require IMDSv2
deny[msg] {
  some r in planned_resources
  r.type == "aws_launch_template"
  some meta in r.change.after.metadata_options
  meta.http_tokens != "required"
  msg := sprintf("SECURITY: %s must enforce IMDSv2 (http_tokens = 'required')", [r.address])
}

# 3. EKS cluster must enable Kubernetes Secrets KMS encryption
deny[msg] {
  some r in planned_resources
  r.type == "aws_eks_cluster"
  count(r.change.after.encryption_config) == 0
  msg := sprintf("SECURITY: %s must configure encryption_config for Kubernetes secrets", [r.address])
}

# 4. EKS cluster must enable control-plane logging
deny[msg] {
  some r in planned_resources
  r.type == "aws_eks_cluster"
  count(r.change.after.enabled_cluster_log_types) == 0
  msg := sprintf("SECURITY: %s must enable at least one control-plane log type", [r.address])
}

# 5. Security groups must not expose sensitive admin/DB ports to 0.0.0.0/0
sensitive_ports := {22, 3389, 5432, 3306}

deny[msg] {
  some r in planned_resources
  r.type == "aws_security_group"
  some rule in r.change.after.ingress
  "0.0.0.0/0" in rule.cidr_blocks
  some p in sensitive_ports
  rule.from_port <= p
  rule.to_port >= p
  msg := sprintf("SECURITY: %s exposes sensitive port %d to 0.0.0.0/0", [r.address, p])
}

# 6. Inline/managed IAM policies in plan must not grant Action '*' on Resource '*'
deny[msg] {
  some r in planned_resources
  r.type in {"aws_iam_policy", "aws_iam_role_policy"}
  doc := json.unmarshal(r.change.after.policy)
  some stmt in doc.Statement
  stmt.Effect == "Allow"
  "*" in stmt.Action
  "*" in stmt.Resource
  msg := sprintf("SECURITY: %s grants wildcard Action '*' on Resource '*'", [r.address])
}

# 7. Any S3 bucket managed in plan must block public ACLs/policies
deny[msg] {
  some r in planned_resources
  r.type == "aws_s3_bucket_public_access_block"
  r.change.after.block_public_acls != true
  msg := sprintf("SECURITY: %s must set block_public_acls = true", [r.address])
}
