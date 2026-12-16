# Evaluated against Terraform plan JSON (`tfplan.json`) in Pipeline B & C.
package main

import future.keywords.in

# 1. VPC must enable DNS support and DNS hostnames (required for EKS private networking)
deny[msg] {
  some r in planned_resources
  r.type == "aws_vpc"
  r.change.after.enable_dns_support != true
  msg := sprintf("NETWORKING: %s must enable DNS support", [r.address])
}

deny[msg] {
  some r in planned_resources
  r.type == "aws_vpc"
  r.change.after.enable_dns_hostnames != true
  msg := sprintf("NETWORKING: %s must enable DNS hostnames", [r.address])
}

# 2. Subnets must not auto-assign public IPs by default
deny[msg] {
  some r in planned_resources
  r.type == "aws_subnet"
  r.change.after.map_public_ip_on_launch == true
  msg := sprintf("NETWORKING: %s must set map_public_ip_on_launch = false", [r.address])
}

# 3. EKS worker node groups must reside in private subnets (Tier == 'private' or 'private' in address)
deny[msg] {
  some r in planned_resources
  r.type == "aws_eks_node_group"
  some pub in planned_resources
  pub.type == "aws_subnet"
  pub.change.after.tags.Tier == "public"
  pub_id := pub.change.after.id
  pub_id != null
  pub_id in r.change.after.subnet_ids
  msg := sprintf("NETWORKING: %s must not place worker nodes in public subnet %s", [r.address, pub.address])
}
