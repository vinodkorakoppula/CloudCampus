# Stage 4 — EKS Version Upgrade (`1.36 → 1.37`) & Zero-Downtime Node Maintenance Guide

> **Looking for the full manual terminal runbook with architecture & sequence diagrams?** See [stage-4-manual-upgrade-runbook.md](file:///vagrant/EduCloud/docs/stage-4-manual-upgrade-runbook.md).

## 1. Scope & Strict Rules

This stage executes a **single-minor-version upgrade** (`1.36 → 1.37`) on the existing three-node Amazon EKS cluster and validates application availability throughout control-plane and one-node-at-a-time worker-node maintenance.

- Never delete and recreate the cluster as an upgrade strategy.
- Upgrade **one minor version at a time** (`1.36 → 1.37`).
- Never upgrade multiple worker nodes simultaneously (`node_max_unavailable = 1`).
- Never force-delete pods or bypass PodDisruptionBudgets (`PDBs`) as a routine shortcut.
- Report all availability test failures honestly—do not claim zero downtime unless measured `failedRequests === 0`.

---

## 2. Pre-Upgrade Assessment & Version Compatibility Matrix

### 2.1 EKS Version & Skew Policy
- **Source version**: `1.36` (EKS Standard Support through August 2, 2027)
- **Target version**: `1.37` (EKS Standard Support through December 1, 2027)
- **Kubernetes version-skew rules**:
  - `kube-apiserver` (`1.37`) may be up to 1–3 minor versions ahead of `kubelet` (`1.36`), while `kubelet` must **never** be newer than `kube-apiserver`. Therefore, **always upgrade the EKS control plane before upgrading worker nodes**.
  - `kubectl` (`v1.37.4` installed on workstation) is supported within ±1 minor version of both `1.36` and `1.37`.

### 2.2 Component Compatibility Matrix
| Component | Baseline (`1.36`) | Target (`1.37`) | Notes |
| :--- | :--- | :--- | :--- |
| EKS Control Plane | `1.36` | `1.37` | Immutable managed upgrade; **cannot be downgraded** |
| Managed Node Group (`AL2023_x86_64_STANDARD`) | `1.36` (3 × `t3.medium`) | `1.37` (`max_unavailable = 1`) | Rolls 1 node at a time |
| `vpc-cni` | `v1.23.3-eksbuild.3` *(queried via AWS)* | Latest `1.37` compatible via `aws_eks_addon_version` | Upgrade immediately after control plane |
| `kube-proxy` | Latest `1.36` | Latest `1.37` compatible | Upgrade with control plane |
| `coredns` | Latest `1.36` | Latest `1.37` compatible | Upgrade with control plane |
| `eks-pod-identity-agent` | Latest `1.36` | Latest `1.37` compatible | Upgrade with control plane |
| `aws-ebs-csi-driver` (if enabled) | Latest `1.36` | Latest `1.37` compatible | Upgrade with control plane |
| EduCloud K8s APIs | `apps/v1`, `v1`, `networking.k8s.io/v1`, `policy/v1`, `storage.k8s.io/v1` | Fully compatible with `1.37` | Zero deprecated `v1beta1` APIs |

### 2.3 Run Pre-Upgrade Assessment
```bash
cd /vagrant/EduCloud
AWS_REGION=us-east-2 CLUSTER_NAME=educloud-eks-lab TARGET_VERSION=1.37 ./scripts/stage4/pre-upgrade-check.sh
```
This records:
- Control plane, node group, add-on versions, and `1.37` add-on compatibility
- Healthy status across all 9 Deployments (`2, 2, 3, 3, 3, 3, 2, 2, 1`) and 8 PDBs
- 2-node drain headroom (`1200m` CPU / `2112Mi` RAM EduCloud requests vs `~3860m` CPU / `~6760Mi` RAM allocatable on 2 `t3.medium` nodes)
- PostgreSQL EBS Volume ID for taking a pre-upgrade snapshot:
  ```bash
  aws ec2 create-snapshot --region us-east-2 --volume-id <EBS_VOL_ID> --description "educloud-pre-upgrade-1.36-to-1.37"
  ```

---

## 3. Explicit Stop Conditions (Abort & Diagnose Before Continuing)

Stop immediately if any of the following occurs:
1. `pre-upgrade-check.sh` reports unready Deployments, fewer than 3 Ready nodes, or deprecated APIs.
2. EKS control-plane upgrade stalls or fails (`kubectl get --raw /healthz` fails or `kube-system` pods fail readiness after add-on updates).
3. Any rolled worker node fails to reach `Ready` on `v1.37.x` within 10 minutes.
4. A PDB blocks eviction because too few healthy replicas exist elsewhere (never force-delete pods as a workaround; inspect why the replacement pod isn't scheduling or passing readiness).
5. Continuous `k6` availability monitoring shows sustained `5xx`/timeout errors after a node roll completes.

---

## 4. Controlled Execution Sequence

> Also automated via [.github/workflows/stage4-eks-upgrade.yml](file:///vagrant/EduCloud/.github/workflows/stage4-eks-upgrade.yml) (gated by `infrastructure-apply` environment approval).

### Phase A — Start Continuous HTTP Availability Monitor
Keep `k6` running continuously from a workstation/runner throughout Phases B and C:
```bash
ALB_URL="http://$(kubectl -n educloud get ingress educloud-ingress -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')"
k6 run -e BASE_URL="$ALB_URL" -e VUS=5 -e DURATION=25m -e SUMMARY_FILE=k6-upgrade-summary.json \
  /vagrant/EduCloud/tests/load/k6-upgrade-monitor.js
```

### Phase B — Control-Plane & Add-on Upgrade (`1.36 → 1.37`)
1. **Why Terraform `-target` in stages**: Updating `kubernetes_version = "1.37"` in `terraform.tfvars` and targeting `aws_eks_cluster.this` first upgrades the control plane while keeping Terraform state synced and leaving worker nodes untouched until validated.
2. **Upgrade control plane**:
   ```bash
   cd /vagrant/EduCloud/infra/terraform
   terraform apply -target=aws_eks_cluster.this -var="kubernetes_version=1.37"
   ```
   *(Control-plane upgrade typically takes 10–15 minutes. Existing workloads continue running on `1.36` worker nodes during control-plane rotation.)*
3. **Validate API & cluster health**:
   ```bash
   /vagrant/EduCloud/scripts/stage4/verify-upgrade-step.sh
   ```
4. **Upgrade compatible EKS add-ons** (`vpc-cni`, `kube-proxy`, `coredns`, `eks-pod-identity-agent`, and `aws-ebs-csi-driver` if enabled):
   ```bash
   terraform apply \
     -target=aws_eks_addon.vpc_cni \
     -target=aws_eks_addon.kube_proxy \
     -target=aws_eks_addon.coredns \
     -target=aws_eks_addon.eks_pod_identity_agent \
     -var="kubernetes_version=1.37"
   ```
   *(If `enable_ebs_csi_driver = true`, include `-target=aws_eks_addon.ebs_csi_driver`.)*
5. **Re-validate**: Ensure `kube-system` pods are `Running` and `coredns` is healthy before touching worker nodes.

### Phase C — Worker-Node Upgrade (`max_unavailable = 1`) & Maintenance Behavior
1. **Managed Node Group Update vs. Manual Cordon/Drain**:
   - **Managed Node Group Rolling Update** (`terraform apply -target=aws_eks_node_group.main` with `update_config.max_unavailable = 1`): AWS EKS automatically cordons 1 node (`SchedulingDisabled`), triggers Kubernetes Eviction API (which strictly **respects PDBs** and `terminationGracePeriodSeconds: 30` + `preStop: sleep 5`), launches a replacement `1.37` EC2 node, waits for it to become `Ready`, terminates the old node, and repeats for nodes 2 and 3.
   - **Manual Cordon & Drain** (`kubectl cordon <node>` → `kubectl drain <node> --ignore-daemonsets --delete-emptydir-data` → `kubectl uncordon <node>`): Used for in-place host maintenance or debugging a specific node without replacing the EC2 instance. Still enforces PDBs via the Eviction API.
2. **Execute controlled node-group upgrade**:
   ```bash
   terraform apply -target=aws_eks_node_group.main -var="kubernetes_version=1.37" -var="node_max_unavailable=1"
   ```
3. **Monitor each node roll**:
   ```bash
   kubectl get nodes -w
   kubectl -n educloud get pods -o wide -w
   kubectl -n educloud get events --sort-by='.lastTimestamp'
   ```
4. **Important Architectural Reality Check (Single-Pod PostgreSQL)**:
   - Stateless replicated services (`frontend`, `api-gateway`, and the 6 microservices) maintain >= 1–2 ready pods on the other 2 nodes during each node drain (`preStop: sleep 5` drains ALB/kube-proxy endpoints gracefully).
   - **However**, `postgres` is a single `Recreate` pod backed by a `ReadWriteOnce` EBS volume. When **the specific worker node hosting `postgres`** is drained, PostgreSQL will experience a brief downtime window (~15–45s) while the pod terminates, the EBS volume detaches, and `postgres` starts on another node in the same AZ. Any DB-dependent request arriving during that window will fail and must be reported honestly (not hidden or excluded). Achieving true zero-downtime across DB node drains requires Amazon RDS Multi-AZ or a replicated PostgreSQL cluster.

---

## 5. Post-Upgrade Validation & Availability Comparison

1. **Verify cluster, nodes, add-ons, and workloads**:
   ```bash
   ALB_URL="$ALB_URL" /vagrant/EduCloud/scripts/stage4/verify-upgrade-step.sh
   EDUCLOUD_BASE_URL="$ALB_URL" node --test /vagrant/EduCloud/app/tests/e2e/acceptance.test.mjs
   ```
   Confirm all 3 nodes report `v1.37.x` and `Ready`.
2. **Run post-upgrade `k6` baseline**:
   ```bash
   k6 run -e BASE_URL="$ALB_URL" -e VUS=5 -e DURATION=2m /vagrant/EduCloud/tests/load/k6-baseline.js
   mv k6-summary.json k6-post-upgrade-summary.json
   ```
3. **Compare Before / During / After availability**:
   ```bash
   node /vagrant/EduCloud/scripts/stage4/compare-k6-results.mjs \
     k6-baseline-summary.json k6-upgrade-summary.json k6-post-upgrade-summary.json
   ```

| Phase | Total Requests | Successful | Failed | Error Rate % | p50 (ms) | p95 (ms) | Max (ms) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Before Upgrade (`1.36`) | *Pending live run* | — | — | — | — | — | — |
| During Upgrade (`1.36 → 1.37`) | *Pending live run* | — | — | — | — | — | — |
| After Upgrade (`1.37`) | *Pending live run* | — | — | — | — | — | — |

---

## 6. Recovery & Rollback Procedures

1. **Control-Plane Rollback Limitation**: Amazon EKS control-plane upgrades **cannot be downgraded** once initiated/completed. If the control plane succeeds (`1.37`) but workloads fail due to add-on/API issues, diagnose and fix the add-on or manifest rather than attempting a downgrade.
2. **Recovering Stuck Node Drains (PDB Deadlock)**:
   - Check why eviction is blocked (`kubectl -n educloud get pdb`, `kubectl -n educloud get pods -o wide`).
   - If a replacement pod is stuck `Pending` on insufficient CPU/memory, verify no unexpected pods are consuming capacity or temporarily scale `node_max_size = 4` and add a surge node rather than deleting PDBs.
3. **Recovering an Unhealthy Node Group (Parallel Replacement Node Group)**:
   - If the `1.37` node group update stalls with `Degraded` nodes, do **not** delete the cluster. Create a temporary parallel managed node group on `1.37` (e.g., `educloud-eks-lab-workers-v2`), cordon and drain the unhealthy old node group node-by-node onto the healthy `v2` nodes, verify all EduCloud pods & `postgres-pvc` are healthy, and then safely remove the degraded old node group.
4. **Application Rollback**: If an application regression occurs independently, roll back via `kubectl -n educloud rollout undo deployment/<service>`.

---

## 7. Stage 4 Execution & Project Completion Status

- **Automation & Runbook Status**: Pre-upgrade assessment script, step-by-step verification helper, continuous `k6` monitor, before/during/after comparison script, reviewer-gated `stage4-eks-upgrade.yml` workflow, and recovery guide are created and locally validated.
- **Live Upgrade Status**: **Pending** — Stage 1 EKS cluster and Stage 3 EduCloud workload deployment have not been executed in AWS yet. Run Stage 1 and Stage 3 first, record the Stage 3 `k6` baseline, and then execute Stage 4 Phases 1–4.
