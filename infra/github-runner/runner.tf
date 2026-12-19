data "aws_ami" "ubuntu_2404" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }

  filter {
    name   = "architecture"
    values = ["x86_64"]
  }
}

resource "aws_instance" "runner" {
  ami                         = data.aws_ami.ubuntu_2404.id
  instance_type               = var.instance_type
  key_name                    = var.key_name != "" ? var.key_name : null
  subnet_id                   = local.subnet_id
  vpc_security_group_ids      = [aws_security_group.runner.id]
  iam_instance_profile        = aws_iam_instance_profile.runner.name
  associate_public_ip_address = var.associate_public_ip
  ebs_optimized               = true
  monitoring                  = true

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.root_volume_size_gb
    encrypted             = true
    delete_on_termination = true

    tags = {
      Name = "${local.name_prefix}-root-ebs"
    }
  }

  user_data_base64 = base64encode(templatefile("${path.module}/user_data.sh.tftpl", {
    aws_region             = var.aws_region
    swap_size_gb           = var.swap_size_gb
    github_repo_url        = var.github_repo_url
    runner_name            = var.runner_name
    runner_labels          = join(",", var.runner_labels)
    ssm_pat_parameter_name = var.ssm_pat_parameter_name
    kubectl_version        = var.kubectl_version
  }))

  user_data_replace_on_change = false

  tags = {
    Name = local.name_prefix
  }
}
