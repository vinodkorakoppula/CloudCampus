output "runner_instance_id" {
  description = "EC2 Instance ID of the GitHub Actions self-hosted runner."
  value       = aws_instance.runner.id
}

output "runner_vpc_id" {
  description = "VPC ID where the runner EC2 instance is deployed."
  value       = local.vpc_id
}

output "runner_subnet_id" {
  description = "Subnet ID where the runner EC2 instance is deployed."
  value       = local.subnet_id
}

output "runner_public_ip" {
  description = "Public IPv4 address (null when deployed in a private subnet)."
  value       = aws_instance.runner.public_ip
}

output "runner_private_ip" {
  description = "Private IPv4 address of the runner instance."
  value       = aws_instance.runner.private_ip
}

output "runner_iam_role_arn" {
  description = "IAM role ARN attached to the runner instance profile."
  value       = aws_iam_role.runner.arn
}

output "ssm_connect_command" {
  description = "AWS CLI command to open a keyless shell on the runner via SSM Session Manager."
  value       = "aws ssm start-session --region ${var.aws_region} --target ${aws_instance.runner.id}"
}

output "ssh_connect_command" {
  description = "SSH command using the configured EC2 key pair (requires ssh_ingress_cidr = '<YOUR_IP>/32')."
  value       = var.key_name != "" && aws_instance.runner.public_ip != null ? "ssh -i ${var.key_name}.pem ubuntu@${aws_instance.runner.public_ip}" : null
}
