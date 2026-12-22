variable "aws_region" {
  description = "AWS region where the EduCloud VPC and EKS cluster will be provisioned."
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Project identifier used in resource naming and tagging."
  type        = string
  default     = "educloud"
}

variable "environment" {
  description = "Deployment environment name (e.g., lab, dev, staging)."
  type        = string
  default     = "lab"
}

variable "cluster_name" {
  description = "Name of the Amazon EKS cluster."
  type        = string
  default     = "educloud-eks-lab"
}

variable "kubernetes_version" {
  description = "Amazon EKS Kubernetes minor version. Selected 1.36 (Standard Support through 2027-08-02) to allow a 1-minor-version upgrade to 1.37 in Stage 4."
  type        = string
  default     = "1.36"

  validation {
    condition     = can(regex("^1\\.[0-9]{2}$", var.kubernetes_version))
    error_message = "kubernetes_version must be in MAJOR.MINOR format (e.g., 1.36)."
  }
}

variable "vpc_cidr" {
  description = "CIDR block for the dedicated EduCloud VPC."
  type        = string
  default     = "10.20.0.0/16"

  validation {
    condition     = can(cidrhost(var.vpc_cidr, 0))
    error_message = "vpc_cidr must be a valid IPv4 CIDR block."
  }
}

variable "az_count" {
  description = "Number of Availability Zones to span across (minimum 2 for EKS HA)."
  type        = number
  default     = 2

  validation {
    condition     = var.az_count >= 2 && var.az_count <= 3
    error_message = "az_count must be 2 or 3."
  }
}

variable "public_subnet_cidrs" {
  description = "List of CIDR blocks for public subnets (one per AZ)."
  type        = list(string)
  default     = ["10.20.1.0/24", "10.20.2.0/24"]

  validation {
    condition     = length(var.public_subnet_cidrs) >= 2
    error_message = "Provide at least 2 public subnet CIDRs across 2 Availability Zones."
  }
}

variable "private_subnet_cidrs" {
  description = "List of CIDR blocks for private subnets hosting EKS worker nodes (one per AZ)."
  type        = list(string)
  default     = ["10.20.11.0/24", "10.20.12.0/24"]

  validation {
    condition     = length(var.private_subnet_cidrs) >= 2
    error_message = "Provide at least 2 private subnet CIDRs across 2 Availability Zones."
  }
}

variable "single_nat_gateway" {
  description = "Use a single NAT Gateway for cost savings in the lab (true) or one NAT Gateway per AZ for outbound HA (false)."
  type        = bool
  default     = true
}

variable "cluster_endpoint_public_access" {
  description = "Whether the Amazon EKS public API server endpoint is enabled for kubectl access."
  type        = bool
  default     = true
}

variable "cluster_endpoint_public_access_cidrs" {
  description = "List of CIDR blocks allowed to reach the public EKS API server endpoint. Restrict to your workstation /32 IP for better security."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "cluster_enabled_log_types" {
  description = "EKS control plane log types to send to CloudWatch Logs."
  type        = list(string)
  default     = ["api", "audit", "authenticator", "controllerManager", "scheduler"]
}

variable "cloudwatch_log_retention_days" {
  description = "Retention period in days for the EKS control plane CloudWatch Log Group."
  type        = number
  default     = 7
}

variable "enable_secrets_encryption" {
  description = "Encrypt Kubernetes Secrets at rest using a dedicated AWS KMS key (~$1/month)."
  type        = bool
  default     = true
}

variable "node_instance_type" {
  description = "EC2 instance type for the managed node group. t3.medium (2 vCPU, 4 GiB, 17 max pods/node) provides headroom for 3-node lab workloads and 1-node-at-a-time drain."
  type        = string
  default     = "t3.medium"
}

variable "node_capacity_type" {
  description = "EC2 capacity type for the managed node group (ON_DEMAND or SPOT). ON_DEMAND is recommended for predictable upgrade/maintenance labs."
  type        = string
  default     = "ON_DEMAND"

  validation {
    condition     = contains(["ON_DEMAND", "SPOT"], var.node_capacity_type)
    error_message = "node_capacity_type must be ON_DEMAND or SPOT."
  }
}

variable "node_disk_size_gb" {
  description = "Root EBS volume size (GiB) for each EKS worker node."
  type        = number
  default     = 30
}

variable "node_desired_size" {
  description = "Desired number of worker nodes in the managed node group."
  type        = number
  default     = 3
}

variable "node_min_size" {
  description = "Minimum number of worker nodes in the managed node group."
  type        = number
  default     = 2
}

variable "node_max_size" {
  description = "Maximum number of worker nodes in the managed node group (allows +1 surge capacity during updates)."
  type        = number
  default     = 4
}

variable "node_max_unavailable" {
  description = "Maximum number of nodes unavailable simultaneously during managed node group updates (must be 1 for one-node-at-a-time maintenance)."
  type        = number
  default     = 1

  validation {
    condition     = var.node_max_unavailable >= 1
    error_message = "node_max_unavailable must be at least 1."
  }
}

variable "admin_principal_arns" {
  description = "Optional list of additional IAM user or role ARNs granted AmazonEKSClusterAdminPolicy via EKS Access Entries."
  type        = list(string)
  default     = []
}

variable "enable_ebs_csi_driver" {
  description = "Whether to install the AWS EBS CSI Driver add-on in Stage 1 (can be kept false in Stage 1 and enabled in Stage 3 for PostgreSQL PVCs)."
  type        = bool
  default     = false
}

variable "enable_alb_controller" {
  description = "Whether to install the AWS Load Balancer Controller via Helm into kube-system (required for EduCloud ALB Ingress)."
  type        = bool
  default     = true
}

variable "alb_controller_chart_version" {
  description = "Helm chart version for aws-load-balancer-controller (https://aws.github.io/eks-charts)."
  type        = string
  default     = "3.8.0"
}

variable "additional_tags" {
  description = "Additional resource tags merged onto all taggable AWS resources."
  type        = map(string)
  default     = {}
}
