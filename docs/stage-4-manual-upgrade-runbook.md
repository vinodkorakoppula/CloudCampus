# Stage 4 — Manual Step-by-Step EKS Upgrade & Zero-Downtime Node Maintenance Runbook

This manual runbook explains **every concept, command, verification check, and recovery step** for upgrading EduCloud's Amazon EKS cluster from **`1.36` → `1.37`** and performing **one-node-at-a-time worker maintenance** directly from your terminal (using `aws`, `kubectl`, and `k6`).

---

## 1. Visual Architecture & Upgrade Diagrams

### 1.1 End-to-End Stage 4 Upgrade Flow
```mermaid
flowchart TD
    A["1. Pre-Upgrade Assessment (Versions, APIs, PDBs, 2-Node Capacity)"] --> B["2. Backup Postgres EBS Snapshot"]
    B --> C["3. Start Continuous k6 Availability Monitor"]
    C --> D["4. Upgrade EKS Control Plane (1.36 -> 1.37)"]
    D --> E{"Control Plane ACTIVE & API Healthy?"}
    E -- No --> STOP1["STOP: Diagnose Control Plane Before Touching Nodes"]
    E -- Yes --> F["5. Upgrade Add-ons (vpc-cni, kube-proxy, coredns, pod-identity, ebs-csi)"]
    F --> G{"System Pods & DNS Healthy?"}
    G -- No --> STOP2["STOP: Fix Add-on Compatibility"]
    G -- Yes --> H["6. Roll Worker Nodes One at a Time (maxUnavailable = 1)"]
    H --> I["7. Stop k6 & Run Post-Upgrade E2E + Baseline Test"]
    I --> J["8. Compare Before / During / After Availability Results"]
```

### 1.2 Kubernetes Version-Skew Rules & Upgrade Order
```mermaid
flowchart LR
    CP["Control Plane: kube-apiserver (Upgrade FIRST: 1.36 -> 1.37)"] --> AD["EKS Add-ons (Upgrade SECOND: Match 1.37)"]
    AD --> WN["Worker Nodes: kubelet & kube-proxy (Upgrade THIRD: 1.36 -> 1.37)"]
    KT["Admin kubectl (v1.37.x, within +/-1 minor version)"] -.-> CP
```
- **Why this order is mandatory**: In Kubernetes, `kubelet` on worker nodes must **never** be newer than `kube-apiserver`. Upgrading the control plane first keeps the cluster compliant with Kubernetes version-skew policy while `1.36` worker nodes continue serving traffic.

### 1.3 Zero-Downtime Pod Eviction Sequence (One Node at a Time)
```mermaid
sequenceDiagram
    participant Op as Operator / EKS Managed Roll
    participant API as kube-apiserver + PDB Controller
    participant N1 as Draining Node 1
    participant Pod as Replicated EduCloud Pod
    participant N2 as Healthy Node 2 / Node 3
    participant ALB as ALB + kube-proxy

    Op->>N1: cordon Node 1 (SchedulingDisabled)
    Op->>API: Evict Pod on Node 1
    API->>API: Check PodDisruptionBudget (minAvailable met?)
    API->>N2: Schedule replacement Pod on Node 2/3
    N2-->>API: Replacement Pod passes /health/ready
    API->>Pod: Send SIGTERM + run preStop ("sleep 5")
    Note over Pod,ALB: 5s preStop window lets ALB & kube-proxy stop routing to terminating Pod
    Pod->>Pod: Graceful server.close() completes in-flight requests
    Pod-->>API: Exit 0 (Clean termination)
    Op->>N1: Verify Node 2/3 Pods Ready, then terminate/uncordon Node 1
```

### 1.4 Stateless Replicated Services vs. Single-Pod PostgreSQL During Drain
```mermaid
flowchart TB
    subgraph Stateless["Stateless Replicated Services (2 or 3 Replicas + PDB)"]
        S1["Node 1 drains -> 1 replica terminates"] --> S2["Nodes 2 & 3 still serve traffic via Readiness + preStop"]
        S2 --> S3["Result: Zero failed requests expected"]
    end
    subgraph Stateful["PostgreSQL Single Pod (1 Replica + ReadWriteOnce EBS)"]
        DB1["If Node hosting Postgres drains"] --> DB2["Recreate strategy terminates Postgres pod"]
        DB2 --> DB3["EBS volume detaches & reattaches in same AZ (~15-45s)"]
        DB3 --> DB4["Result: Brief DB write/read interruption if hit during reattach"]
    end
```

### 1.5 Recovery Decision Flow (If Anything Fails)
```mermaid
flowchart TD
    F["Upgrade Issue Detected"] --> Q1{"Where did it fail?"}
    Q1 -- "Control Plane" --> R1["Note: EKS cannot downgrade. Inspect cluster status/healthz & AWS Health"]
    Q1 -- "Add-on Degraded" --> R2["Check aws eks describe-addon-health; align version via describe-addon-versions"]
    Q1 -- "Node Drain Stuck on PDB" --> R3["Check kubectl get pdb & pending pods; verify 2-node capacity or surge node (Do NOT delete PDBs)"]
    Q1 -- "Node Group Degraded" --> R4["Create parallel 1.37 Managed Node Group -> Cordon/Drain old nodes 1-by-1 -> Delete old Node Group"]
```

---

## 2. Step-by-Step Manual Procedure

### Step 0 — Set Working Environment Variables
Run these once in your terminal so every command targets the right cluster and region:
```bash
export AWS_REGION="us-east-2"
export CLUSTER_NAME="educloud-eks-lab"
export NODEGROUP_NAME="educloud-eks-lab-workers"
export NAMESPACE="educloud"
export TARGET_VERSION="1.37"
```

---

### Step 1 — Pre-Upgrade Assessment & Baseline Snapshot
**Why**: Never upgrade blindly. Record exact baseline versions, confirm all 3 nodes and all 9 Deployments are healthy, verify add-on compatibility for `1.37`, and check that no deprecated Kubernetes APIs exist.

1. **Ensure `kubectl` points to the right cluster**:
   ```bash
   aws eks update-kubeconfig --region "$AWS_REGION" --name "$CLUSTER_NAME"
   kubectl config current-context
   ```
2. **Record current control-plane, node, and add-on versions**:
   ```bash
   aws eks describe-cluster --region "$AWS_REGION" --name "$CLUSTER_NAME" \
     --query 'cluster.{Name:name,Status:status,Version:version,Platform:platformVersion}' --output table

   kubectl get nodes -o wide --label-columns=topology.kubernetes.io/zone,node.kubernetes.io/instance-type

   for addon in vpc-cni kube-proxy coredns eks-pod-identity-agent aws-ebs-csi-driver; do
     echo -n "$addon: current="
     aws eks describe-addon --region "$AWS_REGION" --cluster-name "$CLUSTER_NAME" \
       --addon-name "$addon" --query 'addon.addonVersion' --output text 2>/dev/null || echo "not-installed"
     echo -n "  target($TARGET_VERSION)="
     aws eks describe-addon-versions --region "$AWS_REGION" --kubernetes-version "$TARGET_VERSION" \
       --addon-name "$addon" --query 'addons[0].addonVersions[0].addonVersion' --output text 2>/dev/null || echo "n/a"
   done
   ```
3. **Verify Deployments, PDBs, PVC, and 2-node capacity headroom**:
   ```bash
   kubectl -n "$NAMESPACE" get deployments,pods,pdb,pvc,ingress -o wide
   kubectl describe nodes | grep -E 'Name:|Allocated resources|cpu |memory |pods '
   ```
   **Go/No-Go Check**:
   - Cluster status is `ACTIVE` and version is `1.36`.
   - Exactly `3` nodes are `Ready` across `>= 2` Availability Zones.
   - All Deployments show `READY == UP-TO-DATE == AVAILABLE`.
   - All 8 PDBs show `ALLOWED DISRUPTIONS >= 1` (`frontend`, `api-gateway`, `assessment`, `notification` have `MIN AVAILABLE = 1`; `user`, `course`, `enrollment`, `progress` have `MIN AVAILABLE = 2`).
   - Total EduCloud requests (`1200m` CPU / `2112Mi` RAM) fit comfortably on **2 nodes** (`~3860m` CPU / `~6760Mi` RAM allocatable).

---

### Step 2 — Take Pre-Upgrade PostgreSQL EBS Snapshot (Backup Readiness)
**Why**: `postgres` runs as a single pod on an EBS volume. Taking an EBS snapshot before making cluster changes guarantees you can restore database state if a volume or node fails.

```bash
PVC_PV=$(kubectl -n "$NAMESPACE" get pvc postgres-pvc -o jsonpath='{.spec.volumeName}')
EBS_VOL=$(kubectl get pv "$PVC_PV" -o jsonpath='{.spec.csi.volumeHandle}')
echo "Postgres EBS Volume: $EBS_VOL"

SNAPSHOT_ID=$(aws ec2 create-snapshot \
  --region "$AWS_REGION" \
  --volume-id "$EBS_VOL" \
  --description "educloud-pre-upgrade-1.36-to-1.37" \
  --query 'SnapshotId' --output text)

echo "Created snapshot: $SNAPSHOT_ID"
aws ec2 wait snapshot-completed --region "$AWS_REGION" --snapshot-ids "$SNAPSHOT_ID"
echo "Snapshot $SNAPSHOT_ID completed."
```

---

### Step 3 — Start Continuous HTTP Availability Testing
**Why**: You cannot claim zero downtime from memory or assumptions. Start `k6` in a second terminal window before making any cluster changes and leave it running throughout Steps 4–6.

```bash
export ALB_URL="http://$(kubectl -n "$NAMESPACE" get ingress educloud-ingress -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')"
echo "Testing against: $ALB_URL"

# Verify ALB responds 200 before starting load test
curl -fsS "$ALB_URL/api/health/services"

# Run continuous monitor in Terminal #2 (leave running during upgrade)
k6 run -e BASE_URL="$ALB_URL" -e VUS=5 -e DURATION=30m -e SUMMARY_FILE=k6-upgrade-summary.json \
  /vagrant/EduCloud/tests/load/k6-upgrade-monitor.js
```
*(In Terminal #1, also watch cluster events live: `kubectl -n "$NAMESPACE" get events -w`.)*

---

### Step 4 — Upgrade the EKS Control Plane (`1.36 → 1.37`)
**Why**: Amazon EKS upgrades the managed control plane (`kube-apiserver`, `etcd`, `kube-controller-manager`, `kube-scheduler`) in-place by rotating control-plane instances behind the cluster endpoint. **Control-plane upgrades cannot be downgraded.**

1. **Initiate the control-plane upgrade**:
   ```bash
   aws eks update-cluster-version \
     --region "$AWS_REGION" \
     --name "$CLUSTER_NAME" \
     --kubernetes-version "$TARGET_VERSION"
   ```
2. **Wait for control-plane upgrade completion** (typically 10–15 minutes):
   ```bash
   aws eks wait cluster-active --region "$AWS_REGION" --name "$CLUSTER_NAME"
   aws eks describe-cluster --region "$AWS_REGION" --name "$CLUSTER_NAME" \
     --query 'cluster.{Status:status,Version:version}' --output table
   ```
3. **Validate API & cluster health before moving on**:
   ```bash
   kubectl version
   kubectl get --raw='/readyz?verbose' | tail -n 10
   kubectl get nodes -o wide
   kubectl -n kube-system get pods
   ```
   **Stop Condition**: If `Status != ACTIVE` or `Version != 1.37` or `/readyz` fails, **STOP** and check `aws eks list-updates` / `describe-update` before touching add-ons or nodes.

---

### Step 5 — Upgrade Compatible EKS Add-ons (In Order)
**Why**: Networking (`vpc-cni`), service routing (`kube-proxy`), DNS (`coredns`), IAM (`eks-pod-identity-agent`), and storage (`aws-ebs-csi-driver`) must run `1.37`-compatible builds before rolling worker nodes.

```bash
for addon in vpc-cni kube-proxy coredns eks-pod-identity-agent; do
  TARGET_ADDON_VER=$(aws eks describe-addon-versions \
    --region "$AWS_REGION" \
    --kubernetes-version "$TARGET_VERSION" \
    --addon-name "$addon" \
    --query 'addons[0].addonVersions[0].addonVersion' --output text)

  echo "Updating $addon -> $TARGET_ADDON_VER..."
  aws eks update-addon \
    --region "$AWS_REGION" \
    --cluster-name "$CLUSTER_NAME" \
    --addon-name "$addon" \
    --addon-version "$TARGET_ADDON_VER" \
    --resolve-conflicts OVERWRITE

  aws eks wait addon-active \
    --region "$AWS_REGION" \
    --cluster-name "$CLUSTER_NAME" \
    --addon-name "$addon"
done
```
*(If `aws-ebs-csi-driver` is installed, run the same `update-addon` + `wait addon-active` loop for `aws-ebs-csi-driver`.)*

**Validate System Components**:
```bash
kubectl -n kube-system get pods -o wide
kubectl -n kube-system rollout status deployment/coredns --timeout=120s
```

---

### Step 6 — Controlled Worker-Node Upgrade & Maintenance (One Node at a Time)

#### Understanding Managed Node Group Updates vs. Manual Cordon & Drain
| Aspect | Managed Node Group Update (`maxUnavailable = 1`) | Manual `kubectl cordon` + `kubectl drain` |
| :--- | :--- | :--- |
| **Purpose** | Replaces EC2 worker nodes with new `1.37` AMIs | Evicts pods off an existing node for OS/kernel maintenance or debugging without replacing the instance |
| **How it respects apps** | Cordons 1 node → calls Kubernetes Eviction API (respects PDBs & `terminationGracePeriodSeconds`) → provisions `1.37` node → terminates old node | Operator runs `cordon` → `drain` (also calls Eviction API, respects PDBs) → performs maintenance → `uncordon` |
| **Concurrency control** | Enforced by `updateConfig.maxUnavailable = 1` | Controlled manually by completing validation on Node 1 before starting Node 2 |

#### Option A: Upgrade Managed Node Group (`1.36 → 1.37`, `maxUnavailable = 1`)
1. **Confirm `maxUnavailable = 1` before upgrading**:
   ```bash
   aws eks describe-nodegroup \
     --region "$AWS_REGION" \
     --cluster-name "$CLUSTER_NAME" \
     --nodegroup-name "$NODEGROUP_NAME" \
     --query 'nodegroup.updateConfig' --output json
   ```
   *(Must show `{"maxUnavailable": 1}` — never upgrade multiple nodes simultaneously in this 3-node lab.)*
2. **Start the managed node-group upgrade**:
   ```bash
   aws eks update-nodegroup-version \
     --region "$AWS_REGION" \
     --cluster-name "$CLUSTER_NAME" \
     --nodegroup-name "$NODEGROUP_NAME" \
     --kubernetes-version "$TARGET_VERSION"
   ```
3. **Observe one-node-at-a-time replacement live**:
   ```bash
   # Watch nodes cordon, new 1.37 node join Ready, old 1.36 node drain and terminate
   kubectl get nodes -w

   # In another terminal, watch EduCloud pods reschedule across healthy nodes
   kubectl -n "$NAMESPACE" get pods -o wide -w
   ```
4. **Wait for node-group completion**:
   ```bash
   aws eks wait nodegroup-active \
     --region "$AWS_REGION" \
     --cluster-name "$CLUSTER_NAME" \
     --nodegroup-name "$NODEGROUP_NAME"
   ```

#### Option B: Manual Node-by-Node Cordon & Drain Exercise (One Node at a Time)
Use this procedure when demonstrating or executing manual node maintenance on an individual worker node (repeat **only after** the previous node passes all checks):

1. **Pick Node 1** (save node names):
   ```bash
   kubectl get nodes -o wide
   NODE="<NODE_NAME_1>"
   ```
2. **Cordon Node 1** (prevents new pods from scheduling onto it):
   ```bash
   kubectl cordon "$NODE"
   kubectl get node "$NODE"
   ```
3. **Drain Node 1 gracefully** (respects PDBs and `preStop: sleep 5` — do **not** add `--force`):
   ```bash
   kubectl drain "$NODE" \
     --ignore-daemonsets \
     --delete-emptydir-data \
     --timeout=180s
   ```
4. **Validate rescheduled workloads before proceeding**:
   ```bash
   kubectl -n "$NAMESPACE" get pods -o wide
   kubectl -n "$NAMESPACE" get pdb
   curl -fsS "$ALB_URL/api/health/services"
   ```
   Confirm every rescheduled pod is `Running` and `READY` (`1/1`) on the remaining two nodes.
5. **Uncordon Node 1** after maintenance completes:
   ```bash
   kubectl uncordon "$NODE"
   kubectl get node "$NODE"
   ```
6. **Wait until `kubectl get nodes` shows all 3 nodes `Ready` and all Deployments healthy**, then repeat Steps 1–5 for Node 2 and Node 3.

> **Keep Terraform State Synced**: After manual AWS CLI upgrades (`Steps 4–6`), set `kubernetes_version = "1.37"` in `/vagrant/EduCloud/infra/terraform/terraform.tfvars` and run `terraform plan` (which should show `0 to add, 0 to change, 0 to destroy` or update add-on tags cleanly without recreating resources).

---

### Step 7 — Post-Upgrade Validation & Availability Report
1. **Stop the continuous `k6` monitor** cleanly in Terminal #2 using **`Ctrl+C`** (sends `SIGINT` so `k6` writes `k6-upgrade-summary.json`).
2. **Verify all 3 nodes run `v1.37.x` and all add-ons/workloads are healthy**:
   ```bash
   /vagrant/EduCloud/scripts/stage4/verify-upgrade-step.sh
   ```
3. **Run the complete student end-to-end acceptance workflow**:
   ```bash
   EDUCLOUD_BASE_URL="$ALB_URL" node --test /vagrant/EduCloud/app/tests/e2e/acceptance.test.mjs
   ```
4. **Run post-upgrade `k6` baseline test**:
   ```bash
   k6 run -e BASE_URL="$ALB_URL" -e VUS=5 -e DURATION=2m /vagrant/EduCloud/tests/load/k6-baseline.js
   mv k6-summary.json k6-post-upgrade-summary.json
   ```
5. **Compare Before / During / After availability**:
   ```bash
   node /vagrant/EduCloud/scripts/stage4/compare-k6-results.mjs \
     k6-baseline-summary.json k6-upgrade-summary.json k6-post-upgrade-summary.json
   ```
   - If `failedRequests === 0` across all phases: measured zero downtime is confirmed.
   - If `failedRequests > 0` (for example, during the ~15–45s single-pod PostgreSQL EBS reattach window when its host node drained): **report the exact failed count, error rate, and root cause honestly**.

---

## 3. Manual Recovery Procedures

### Scenario 1: Drain Hangs on `Cannot evict pod as it would violate the pod's disruption budget`
- **Cause**: Another replica of the same service is not yet `Ready` on a remaining node (e.g., pending CPU/memory or failing readiness probe).
- **Fix (Do NOT delete PDBs)**:
  ```bash
  kubectl -n "$NAMESPACE" get pdb
  kubectl -n "$NAMESPACE" describe pod <pending-or-unready-pod>
  ```
  Resolve why the replacement pod is unready (e.g., image pull or capacity), wait for it to turn `1/1 Running`, and the drain will automatically proceed.

### Scenario 2: `postgres` Pod Stuck in `ContainerCreating` (`Multi-Attach error for volume`)
- **Cause**: Old node lost network or terminated slowly before detaching the EBS volume.
- **Fix**: Verify the old pod is fully gone (`kubectl -n educloud get pods -l app.kubernetes.io/name=postgres`). Once the old EC2 instance/pod finishes detaching, CSI attaches the volume to the new pod in the same AZ.

### Scenario 3: Managed Node Group Upgrade Fails / Leaves Unhealthy Nodes
- **Fix (Never delete the cluster)**:
  1. Create a second Managed Node Group (`educloud-eks-lab-workers-v2`) on Kubernetes `1.37` in the same private subnets.
  2. Wait for the 3 new `1.37` nodes to become `Ready`.
  3. Cordon and drain the old unhealthy node group nodes one by one (`kubectl cordon` → `kubectl drain --ignore-daemonsets --delete-emptydir-data`).
  4. Verify all EduCloud pods and `postgres-pvc` are healthy on `v2` nodes.
  5. Delete only the old unhealthy node group (`aws eks delete-nodegroup`).
