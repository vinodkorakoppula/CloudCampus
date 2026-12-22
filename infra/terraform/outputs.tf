output "aws_region" {
  description = "AWS region where the infrastructure is deployed."
  value       = var.aws_region
}

output "vpc_id" {
  description = "ID of the dedicated EduCloud VPC."
  value       = aws_vpc.this.id
}

output "availability_zones" {
  description = "Availability Zones used across public and private subnets."
  value       = local.azs
}

output "public_subnet_ids" {
  description = "IDs of the public subnets."
  value       = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  description = "IDs of the private subnets hosting the EKS worker nodes."
  value       = aws_subnet.private[*].id
}

output "nat_gateway_public_ips" {
  description = "Public Elastic IP(s) assigned to the NAT Gateway(s)."
  value       = aws_eip.nat[*].public_ip
}

output "cluster_name" {
  description = "Amazon EKS cluster name."
  value       = aws_eks_cluster.this.name
}

output "cluster_arn" {
  description = "Amazon EKS cluster ARN."
  value       = aws_eks_cluster.this.arn
}

output "cluster_version" {
  description = "Kubernetes version running on the EKS control plane."
  value       = aws_eks_cluster.this.version
}

output "cluster_endpoint" {
  description = "HTTPS endpoint for the Amazon EKS API server."
  value       = aws_eks_cluster.this.endpoint
}

output "cluster_certificate_authority_data" {
  description = "Base64-encoded certificate authority data for the EKS cluster."
  value       = aws_eks_cluster.this.certificate_authority[0].data
  sensitive   = true
}

output "cluster_security_group_id" {
  description = "Cluster security group ID created by Amazon EKS."
  value       = aws_eks_cluster.this.vpc_config[0].cluster_security_group_id
}

output "oidc_provider_arn" {
  description = "ARN of the IAM OIDC provider for IRSA."
  value       = aws_iam_openid_connect_provider.eks.arn
}

output "oidc_provider_url" {
  description = "Issuer URL of the IAM OIDC provider."
  value       = aws_eks_cluster.this.identity[0].oidc[0].issuer
}

output "node_group_id" {
  description = "ID of the managed node group."
  value       = aws_eks_node_group.main.id
}

output "node_group_status" {
  description = "Status of the managed node group."
  value       = aws_eks_node_group.main.status
}

output "node_role_arn" {
  description = "IAM role ARN assigned to the worker nodes."
  value       = aws_iam_role.eks_nodes.arn
}

output "addon_versions" {
  description = "Resolved EKS add-on versions installed on the cluster."
  value = merge(
    {
      vpc-cni                = aws_eks_addon.vpc_cni.addon_version
      kube-proxy             = aws_eks_addon.kube_proxy.addon_version
      coredns                = aws_eks_addon.coredns.addon_version
      eks-pod-identity-agent = aws_eks_addon.eks_pod_identity_agent.addon_version
    },
    var.enable_ebs_csi_driver ? {
      aws-ebs-csi-driver = aws_eks_addon.ebs_csi_driver[0].addon_version
    } : {}
  )
}

output "configure_kubectl_command" {
  description = "AWS CLI command to configure kubectl for this EKS cluster."
  value       = "aws eks update-kubeconfig --region ${var.aws_region} --name ${aws_eks_cluster.this.name}"
}

output "ecr_registry" {
  description = "Amazon ECR registry hostname for EduCloud container images."
  value       = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${var.aws_region}.amazonaws.com"
}

output "ecr_repository_urls" {
  description = "Map of EduCloud service names to Amazon ECR repository URLs."
  value       = { for k, repo in aws_ecr_repository.educloud : k => repo.repository_url }
}

output "alb_controller_role_arn" {
  description = "IRSA IAM role ARN for the AWS Load Balancer Controller (when enabled)."
  value       = var.enable_alb_controller ? aws_iam_role.alb_controller[0].arn : null
}
