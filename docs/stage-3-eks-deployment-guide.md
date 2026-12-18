# Stage 3 — Deploy EduCloud to Amazon EKS Guide

## 1. Overview & Repository Structure

Stage 3 packages and deploys the validated EduCloud Stage 2 application into the `educloud` namespace on Amazon EKS using Kustomize manifests, Amazon ECR immutable image digests built by GitHub Actions, PodDisruptionBudgets, hostname topology spread constraints, and an AWS Load Balancer Controller Ingress.

> **CI/CD Automation**: Container builds, SAST/SCA/secret/IaC/container/DAST security scans, SBOM generation, Docker Hub publishing, and EKS promotion are automated in [.github/workflows/educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml) (see [stage-3-devsecops-cicd-guide.md](file:///vagrant/EduCloud/docs/stage-3-devsecops-cicd-guide.md)).

```text
/vagrant/EduCloud/
├── k8s/
│   ├── base/
│   │   ├── namespace.yaml                # Dedicated `educloud` namespace
│   │   ├── configmap.yaml                # Non-sensitive service URLs & runtime flags
│   │   ├── postgres-init-configmap.yaml  # Creates 6 logical DBs on first Postgres boot
│   │   ├── secret.example.yaml           # Secret template (no real values committed)
│   │   ├── postgres.yaml                 # Encrypted gp3 StorageClass + PVC + Recreate Deployment
│   │   ├── microservices.yaml            # 6 microservices (3/3/3/3/2/2 replicas)
│   │   ├── gateway-and-frontend.yaml     # API Gateway (2) & Frontend (2)
│   │   ├── pdbs.yaml                     # PodDisruptionBudgets permitting 1-node drain
│   │   ├── ingress.yaml                  # Single shared ALB (/api -> gateway, / -> frontend)
│   │   └── kustomization.yaml
│   ├── network-policies/
│   │   ├── policies.yaml                 # Optional least-privilege Ingress NetworkPolicies
│   │   └── kustomization.yaml
│   └── overlays/
│       └── eks/
│           └── kustomization.yaml        # Amazon ECR image coordinates & pinned tags/digests
├── scripts/stage3/
│   └── create-k8s-secrets.sh             # Generates/applies `educloud-secrets` out-of-band
└── tests/load/
    └── k6-baseline.js                    # Repeatable HTTP availability & latency test
```

---

## 2. Prerequisites on the Stage 1 EKS Cluster

Before deploying EduCloud to EKS:
1. **Enable EBS CSI Driver** in `/vagrant/EduCloud/infra/terraform/terraform.tfvars`:
   ```hcl
   enable_ebs_csi_driver = true
   ```
   Apply Stage 1 Terraform (`terraform apply`) so the `aws-ebs-csi-driver` add-on and its IRSA role are active (required for `postgres-pvc`).
2. **Install AWS Load Balancer Controller** (cost-conscious single ALB entry point):
   - Download the official AWS Load Balancer Controller IAM policy (`iam_policy.json`), create `AWSLoadBalancerControllerIAMPolicy`, bind an IRSA ServiceAccount (`kube-system/aws-load-balancer-controller`), and install via Helm:
     ```bash
     helm repo add eks https://aws.github.io/eks-charts
     helm repo update
     helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
       -n kube-system \
       --set clusterName=educloud-eks-lab \
       --set serviceAccount.create=false \
       --set serviceAccount.name=aws-load-balancer-controller \
       --set region=<AWS_REGION> \
       --set vpcId=<VPC_ID>
     ```
   - Stage 1 networking already tagged public subnets with `kubernetes.io/role/elb = 1` and private subnets with `kubernetes.io/role/internal-elb = 1`.

---

## 3. Container Image Publishing (Amazon ECR via GitHub Actions)

Images are built, scanned with Grype + Syft SBOMs, and pushed to **Amazon ECR** (`165772574557.dkr.ecr.<REGION>.amazonaws.com/educloud/<service>`) via GitHub OIDC inside [.github/workflows/educloud-devsecops-pipeline.yml](file:///vagrant/EduCloud/.github/workflows/educloud-devsecops-pipeline.yml).

- Repositories are provisioned in Terraform ([infra/terraform/ecr.tf](file:///vagrant/EduCloud/infra/terraform/ecr.tf)) with `IMMUTABLE` tags, `scan_on_push = true`, KMS encryption, `force_delete = true`, and a 10-image lifecycle policy.
- Every image uses immutable tags (`sha-<12_char_sha>` and optional `v*.*.*` release tags) and is promoted to EKS by exact `@sha256:...` digest.
- EKS worker nodes pull from ECR natively via `AmazonEC2ContainerRegistryReadOnly` (no `imagePullSecrets` needed).
- See [stage-3-devsecops-cicd-guide.md](file:///vagrant/EduCloud/docs/stage-3-devsecops-cicd-guide.md) for AWS OIDC setup, scanner gates, and EKS permissions.

---

## 4. Architecture & Scheduling Design Notes

### Capacity Validation (`3 × t3.medium`)
- **Node allocatable budget**: ~1930m CPU, ~3380 MiB RAM, 17 pods per `t3.medium` (51 pod IPs across 3 nodes; 34 pod IPs on 2 nodes during a 1-node drain).
- **EduCloud requested totals (21 pods)**:
  - `postgres` (1): `150m` CPU / `256Mi` RAM
  - `frontend` (2): `100m` CPU / `128Mi` RAM
  - `api-gateway` (2): `150m` CPU / `192Mi` RAM
  - 6 microservices (16 pods total: `3+3+3+3+2+2`): `800m` CPU / `1536Mi` RAM
  - **Total EduCloud requests**: **`1200m` CPU (`1.2 vCPU`)** and **`2112 MiB` RAM** — fits comfortably on 3 nodes and still fits on **2 nodes** (`3860m` CPU / `6760 MiB` RAM) during one-node-at-a-time Stage 4 maintenance.

### Topology Spread & Availability Behavior
- Every replicated Deployment sets `topologySpreadConstraints` on `topologyKey: kubernetes.io/hostname` with `maxSkew: 1` and `whenUnsatisfiable: ScheduleAnyway`.
- With 3 healthy nodes, Kubernetes distributes 3-replica services (`1-1-1`) and 2-replica services (`1-1-0`) evenly.
- If a node or Availability Zone becomes unavailable, `ScheduleAnyway` allows replacement pods to schedule onto the remaining nodes instead of staying `Pending`.

### PodDisruptionBudgets (PDBs)
- **3-replica services** (`user`, `course`, `enrollment`, `progress`): `minAvailable: 2`.
- **2-replica services** (`frontend`, `api-gateway`, `assessment`, `notification`): `minAvailable: 1`.
- These values allow a single node to be cordoned and drained without blocking voluntary evictions, while preventing simultaneous multi-node evictions.
- **Important limitation**: PDBs only govern voluntary evictions (`kubectl drain`, managed node-group updates); they do **not** prevent downtime from unexpected EC2 crashes or hardware failures.

### PostgreSQL Storage & Backup/Recovery Limitations
- `postgres` uses a `10Gi` encrypted `gp3` EBS volume (`WaitForFirstConsumer`) and `strategy.type: Recreate` (mandatory for `ReadWriteOnce` volumes so replacement pods never stall on multi-attach).
- **Explicit limitation**: A single PostgreSQL pod is **not highly available**. If its worker node drains or fails, PostgreSQL experiences brief downtime while the pod reschedules in the same AZ and reattaches the EBS volume. For production, migrate to Amazon RDS Multi-AZ with automated snapshots and Point-in-Time Recovery (PITR). For lab backups, take EBS volume snapshots or `pg_dumpall` before Stage 4 upgrades.

### Secrets & Future Enhancement
- Secrets (`PGUSER`, `PGPASSWORD`, `JWT_SECRET`) are applied directly into the cluster via `scripts/stage3/create-k8s-secrets.sh` and never committed to Git.
- **Production enhancement**: Install **External Secrets Operator (ESO)** backed by **AWS Secrets Manager** (using EKS Pod Identity or IRSA) to rotate and sync `educloud-secrets` automatically.

### Optional NetworkPolicies
- `k8s/network-policies/` provides default-deny ingress plus least-privilege allow rules (e.g., only microservices can reach `postgres:5432`).
- Apply **only** if AWS VPC CNI NetworkPolicy enforcement is enabled (`enableNetworkPolicy: "true"` in `vpc-cni` add-on configuration):
  ```bash
  kubectl apply -k /vagrant/EduCloud/k8s/network-policies
  ```

---

## 5. Deployment & Validation Commands

1. **Create `educloud` namespace and `educloud-secrets`** (never commit secrets):
   ```bash
   /vagrant/EduCloud/scripts/stage3/create-k8s-secrets.sh
   ```
2. **Deploy EduCloud manifests via Kustomize**:
   ```bash
   kubectl apply -k /vagrant/EduCloud/k8s/overlays/eks
   ```
3. **Validate Deployments, Services, Pods, PVC, and Ingress**:
   ```bash
   kubectl -n educloud get deployments,pods -o wide
   kubectl -n educloud get svc,endpoints,pdb,pvc,ingress
   ```
   Confirm:
   - All 9 Deployments show `READY` matching desired (`1` postgres, `2` frontend, `2` api-gateway, `3/3/3/3/2/2` microservices).
   - No pods are `Pending`, `CrashLoopBackOff`, or `ImagePullBackOff`.
   - `postgres-pvc` is `Bound`.
   - Replicas are spread across all 3 worker nodes (`NODE` column in `get pods -o wide`).
4. **Capture ALB URL and run the functional student acceptance test**:
   ```bash
   ALB_URL="http://$(kubectl -n educloud get ingress educloud-ingress -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')"
   echo "EduCloud URL: $ALB_URL"
   curl -fsS "$ALB_URL/api/health/services"
   EDUCLOUD_BASE_URL="$ALB_URL" node --test /vagrant/EduCloud/app/tests/e2e/acceptance.test.mjs
   ```
5. **Run Baseline Availability Test (`k6`)**:
   ```bash
   k6 run -e BASE_URL="$ALB_URL" -e VUS=5 -e DURATION=2m /vagrant/EduCloud/tests/load/k6-baseline.js
   ```
   *(Or via Docker: `docker run --rm -i -e BASE_URL="$ALB_URL" grafana/k6:0.54.0 run - < /vagrant/EduCloud/tests/load/k6-baseline.js`.)*
6. **Record Baseline Snapshot (Required before Stage 4)**:
   ```bash
   kubectl version
   kubectl get nodes -o wide
   kubectl -n educloud get deploy,pdb
   ```

---

## 6. Rollback Instructions

- **Roll back a single Deployment**:
  ```bash
  kubectl -n educloud rollout history deployment/<service-name>
  kubectl -n educloud rollout undo deployment/<service-name>
  kubectl -n educloud rollout status deployment/<service-name>
  ```
- **Roll back all services to a previous pinned tag**:
  Update `newTag` in `k8s/overlays/eks/kustomization.yaml` back to the prior known-good tag (e.g., `v1.0.0`) and run:
  ```bash
  kubectl apply -k /vagrant/EduCloud/k8s/overlays/eks
  ```

---

## 7. Stage 3 Deployment Completion Report (Current Status)

- **Deliverables Status**: Kustomize manifests (Docker Hub overlay), 14-stage GitHub Actions DevSecOps pipeline, scanner configs (Semgrep, OSV-Scanner, Gitleaks, Grype, Syft, Checkov, OWASP ZAP), `package-lock.json` lockfiles, per-service unit tests + coverage, `k6` baseline script, and Stage 3 documentation created and locally validated.
- **Live Cluster Execution Status**: **Pending** — Stage 1 EKS cluster has not been provisioned in AWS yet, so pushing to GitHub/Docker Hub, `kubectl apply -k`, live pod distribution checks, and live `k6` baseline results remain to be executed once Stage 1 EKS is applied.
