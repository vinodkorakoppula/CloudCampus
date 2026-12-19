variable "aws_region" {
  description = "AWS region where the self-hosted GitHub Actions runner EC2 instance will be deployed."
  type        = string
  default     = "us-east-2"
}

variable "project_name" {
  description = "Project identifier used in resource naming and tagging."
  type        = string
  default     = "educloud"
}

variable "environment" {
  description = "Deployment environment name."
  type        = string
  default     = "lab"
}

variable "instance_type" {
  description = "EC2 instance type for the self-hosted runner. t3.large (2 vCPU, 8 GiB RAM) is recommended for Stage 13 DAST + Grype; t2.medium/t3.medium (4 GiB) relies on swap."
  type        = string
  default     = "t3.large"
}

variable "root_volume_size_gb" {
  description = "Encrypted gp3 root EBS volume size (GiB) for Docker layers, Grype/OSV DBs, and scanner images."
  type        = number
  default     = 50

  validation {
    condition     = var.root_volume_size_gb >= 30
    error_message = "root_volume_size_gb must be at least 30 GiB for Docker builds and security scanner images."
  }
}

variable "swap_size_gb" {
  description = "Swapfile size (GiB) created at boot as memory headroom (recommended 4 GiB, especially on 4 GiB instances like t2.medium/t3.medium)."
  type        = number
  default     = 4
}

variable "use_default_vpc" {
  description = "Deploy the runner into the AWS account's existing default VPC in aws_region (us-east-2)."
  type        = bool
  default     = true
}

variable "create_vpc" {
  description = "Create a dedicated standalone VPC instead of using the default VPC (ignored when use_default_vpc = true or existing_vpc_id is set)."
  type        = bool
  default     = false
}

variable "runner_vpc_cidr" {
  description = "CIDR block for the dedicated runner VPC when create_vpc = true."
  type        = string
  default     = "10.30.0.0/16"
}

variable "runner_subnet_cidr" {
  description = "Public subnet CIDR block for the dedicated runner VPC when create_vpc = true."
  type        = string
  default     = "10.30.1.0/24"
}

variable "existing_vpc_id" {
  description = "Existing VPC ID when create_vpc = false (e.g., Stage 1 VPC)."
  type        = string
  default     = ""
}

variable "existing_subnet_id" {
  description = "Existing subnet ID when create_vpc = false (use a private subnet with NAT Gateway or a public subnet)."
  type        = string
  default     = ""
}

variable "associate_public_ip" {
  description = "Assign a public IPv4 address for outbound internet access (true when in a public subnet without NAT Gateway; false in a private subnet behind NAT)."
  type        = bool
  default     = true
}

variable "key_name" {
  description = "Existing EC2 Key Pair name in AWS for SSH access (set empty string to disable key pair attachment)."
  type        = string
  default     = "educloud"
}

variable "ssh_ingress_cidr" {
  description = "Optional CIDR block (e.g. YOUR_IP/32) allowed to SSH (port 22) into the runner. Leave empty to keep port 22 closed and use AWS SSM Session Manager."
  type        = string
  default     = ""

  validation {
    condition     = var.ssh_ingress_cidr == "" || (can(cidrhost(var.ssh_ingress_cidr, 0)) && var.ssh_ingress_cidr != "0.0.0.0/0")
    error_message = "ssh_ingress_cidr must be empty or a valid IPv4 CIDR block other than 0.0.0.0/0 (use YOUR_IP/32)."
  }
}

variable "github_repo_url" {
  description = "Target GitHub repository URL for registering the self-hosted runner."
  type        = string
  default     = "https://github.com/vinodkorakoppula/CloudCampus"
}

variable "runner_name" {
  description = "Name registered in GitHub Actions for this self-hosted runner."
  type        = string
  default     = "educloud-ec2-runner"
}

variable "runner_labels" {
  description = "Custom labels assigned to the self-hosted runner in addition to GitHub defaults."
  type        = list(string)
  default     = ["self-hosted", "linux", "x64", "educloud"]
}

variable "ssm_pat_parameter_name" {
  description = "Optional AWS SSM SecureString parameter storing a fine-grained GitHub PAT (Administration: Read & Write) for unattended registration at boot. Leave unchanged if registering manually via SSM Session Manager."
  type        = string
  default     = "/educloud/github-runner/github-pat"
}

variable "kubectl_version" {
  description = "kubectl version installed on the runner (matches EKS control plane compatibility)."
  type        = string
  default     = "v1.32.2"
}

variable "additional_tags" {
  description = "Additional tags merged onto all runner resources."
  type        = map(string)
  default     = {}
}
