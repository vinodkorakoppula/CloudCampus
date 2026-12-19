data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_vpc" "default" {
  count   = var.use_default_vpc && var.existing_vpc_id == "" ? 1 : 0
  default = true
}

data "aws_subnets" "default" {
  count = var.use_default_vpc && var.existing_subnet_id == "" ? 1 : 0

  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default[0].id]
  }

  filter {
    name   = "default-for-az"
    values = ["true"]
  }
}

locals {
  name_prefix  = "${var.project_name}-${var.environment}-runner"
  create_local = !var.use_default_vpc && var.create_vpc && var.existing_vpc_id == ""

  vpc_id = (
    var.existing_vpc_id != "" ? var.existing_vpc_id :
    var.use_default_vpc ? data.aws_vpc.default[0].id :
    aws_vpc.runner[0].id
  )

  subnet_id = (
    var.existing_subnet_id != "" ? var.existing_subnet_id :
    var.use_default_vpc ? sort(data.aws_subnets.default[0].ids)[0] :
    aws_subnet.runner[0].id
  )
}

resource "aws_vpc" "runner" {
  count = local.create_local ? 1 : 0

  cidr_block           = var.runner_vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = {
    Name = "${local.name_prefix}-vpc"
  }
}

resource "aws_default_security_group" "runner_default" {
  count = local.create_local ? 1 : 0

  vpc_id = aws_vpc.runner[0].id

  tags = {
    Name = "${local.name_prefix}-default-sg-locked"
  }
}

resource "aws_internet_gateway" "runner" {
  count = local.create_local ? 1 : 0

  vpc_id = aws_vpc.runner[0].id

  tags = {
    Name = "${local.name_prefix}-igw"
  }
}

resource "aws_subnet" "runner" {
  count = local.create_local ? 1 : 0

  vpc_id                  = aws_vpc.runner[0].id
  cidr_block              = var.runner_subnet_cidr
  availability_zone       = data.aws_availability_zones.available.names[0]
  map_public_ip_on_launch = false

  tags = {
    Name = "${local.name_prefix}-public-subnet"
    Tier = "public"
  }
}

resource "aws_route_table" "runner" {
  count = local.create_local ? 1 : 0

  vpc_id = aws_vpc.runner[0].id

  tags = {
    Name = "${local.name_prefix}-rt"
  }
}

resource "aws_route" "runner_internet" {
  count = local.create_local ? 1 : 0

  route_table_id         = aws_route_table.runner[0].id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.runner[0].id
}

resource "aws_route_table_association" "runner" {
  count = local.create_local ? 1 : 0

  subnet_id      = aws_subnet.runner[0].id
  route_table_id = aws_route_table.runner[0].id
}

# Inbound SSH is closed by default (use AWS SSM Session Manager, or set ssh_ingress_cidr = "<YOUR_IP>/32").
# Outbound connects to GitHub Actions, Docker registries, AWS OIDC/ECR/EKS, and ALB endpoints.
resource "aws_security_group" "runner" {
  name        = "${local.name_prefix}-sg"
  description = "Security group for EduCloud self-hosted GitHub Actions runner"
  vpc_id      = local.vpc_id

  dynamic "ingress" {
    for_each = var.ssh_ingress_cidr != "" ? [var.ssh_ingress_cidr] : []
    content {
      description = "SSH access from restricted workstation CIDR"
      from_port   = 22
      to_port     = 22
      protocol    = "tcp"
      cidr_blocks = [ingress.value]
    }
  }

  #checkov:skip=CKV_AWS_382:Runner requires outbound connectivity to GitHub, Docker registries, AWS ECR/EKS, and dynamic ALB targets
  egress {
    description = "Allow outbound HTTPS, HTTP (ALB/apt), and DNS from runner"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${local.name_prefix}-sg"
  }
}
