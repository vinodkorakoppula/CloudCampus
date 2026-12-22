# ==============================================================================
# AWS Load Balancer Controller (IRSA Role + Inline Policy + Helm Release)
# ==============================================================================
# Uses an inline role policy (`aws_iam_role_policy`) under `educloud-eks-lab-*`
# so EduCloudStage1TerraformCICD does not require managed iam:CreatePolicy rights.

data "aws_iam_policy_document" "alb_controller_assume_role" {
  count = var.enable_alb_controller ? 1 : 0

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.eks.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_provider_host}:sub"
      values   = ["system:serviceaccount:kube-system:aws-load-balancer-controller"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_provider_host}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "alb_controller" {
  count = var.enable_alb_controller ? 1 : 0

  name               = "${var.cluster_name}-alb-controller-irsa-role"
  assume_role_policy = data.aws_iam_policy_document.alb_controller_assume_role[0].json

  tags = {
    Name = "${var.cluster_name}-alb-controller-irsa-role"
  }
}

resource "aws_iam_role_policy" "alb_controller" {
  count = var.enable_alb_controller ? 1 : 0

  name   = "${var.cluster_name}-alb-controller-policy"
  role   = aws_iam_role.alb_controller[0].id
  policy = jsonencode(jsondecode(file("${path.module}/alb_controller_iam_policy.json")))
}

resource "helm_release" "aws_load_balancer_controller" {
  count = var.enable_alb_controller ? 1 : 0

  name       = "aws-load-balancer-controller"
  repository = "https://aws.github.io/eks-charts"
  chart      = "aws-load-balancer-controller"
  version    = var.alb_controller_chart_version
  namespace  = "kube-system"
  timeout    = 300
  wait       = true

  set {
    name  = "clusterName"
    value = aws_eks_cluster.this.name
  }

  set {
    name  = "region"
    value = var.aws_region
  }

  set {
    name  = "vpcId"
    value = aws_vpc.this.id
  }

  set {
    name  = "serviceAccount.create"
    value = "true"
  }

  set {
    name  = "serviceAccount.name"
    value = "aws-load-balancer-controller"
  }

  set {
    name  = "serviceAccount.annotations.eks\\.amazonaws\\.com/role-arn"
    value = aws_iam_role.alb_controller[0].arn
  }

  depends_on = [
    aws_eks_node_group.main,
    aws_iam_role_policy.alb_controller,
    aws_eks_addon.coredns,
  ]
}
