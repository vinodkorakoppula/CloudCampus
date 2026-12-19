data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}

data "aws_iam_policy_document" "runner_assume_role" {
  statement {
    sid     = "EC2AssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "runner" {
  name               = "${local.name_prefix}-role"
  assume_role_policy = data.aws_iam_policy_document.runner_assume_role.json

  tags = {
    Name = "${local.name_prefix}-role"
  }
}

# Enables keyless shell access via AWS Systems Manager Session Manager (no SSH key/port 22).
resource "aws_iam_role_policy_attachment" "runner_ssm_core" {
  role       = aws_iam_role.runner.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# Allows optional boot-time fetch of GitHub PAT from SSM Parameter Store so no token
# is ever stored in Terraform state or EC2 user_data.
data "aws_iam_policy_document" "runner_ssm_param" {
  statement {
    sid    = "ReadGitHubRunnerSSMParameter"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
    ]
    resources = [
      "arn:${data.aws_partition.current.partition}:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/educloud/github-runner/*",
    ]
  }
}

resource "aws_iam_role_policy" "runner_ssm_param" {
  name   = "${local.name_prefix}-ssm-param"
  role   = aws_iam_role.runner.id
  policy = data.aws_iam_policy_document.runner_ssm_param.json
}

resource "aws_iam_instance_profile" "runner" {
  name = "${local.name_prefix}-profile"
  role = aws_iam_role.runner.name
}
