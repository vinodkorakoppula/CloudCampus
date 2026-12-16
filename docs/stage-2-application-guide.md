# Stage 2 — EduCloud Microservices Application Guide

## 1. Architecture & Service Responsibilities

```mermaid
flowchart LR
    Browser["Browser (Student / Admin)"] -->|HTTP :8080| FE["Frontend (React + Nginx Unprivileged)"]
    FE -->|/api/* proxy| GW["API Gateway (:3000)"]
    GW -->|/api/users| US["User Service (:3001)"]
    GW -->|/api/courses| CS["Course Service (:3002)"]
    GW -->|/api/enrollments| ES["Enrollment Service (:3003)"]
    GW -->|/api/progress| PS["Progress Service (:3004)"]
    GW -->|/api/assessments| AS["Assessment Service (:3005)"]
    GW -->|/api/notifications| NS["Notification Service (:3006)"]

    ES -->|Verify course| CS
    PS -->|Verify enrollment| ES
    PS -->|Verify lesson| CS
    ES -->|In-app alert| NS
    PS -->|In-app alert| NS
    AS -->|In-app alert| NS

    US --> DB1[("educloud_users")]
    CS --> DB2[("educloud_courses")]
    ES --> DB3[("educloud_enrollments")]
    PS --> DB4[("educloud_progress")]
    AS --> DB5[("educloud_assessments")]
    NS --> DB6[("educloud_notifications")]
```

### Data Ownership & Trade-Offs
- **Design**: One PostgreSQL 16 instance hosting **six isolated logical databases** (`educloud_users`, `educloud_courses`, `educloud_enrollments`, `educloud_progress`, `educloud_assessments`, `educloud_notifications`), initialized by `/vagrant/EduCloud/app/db/init/01-create-databases.sql` and per-service idempotent schema initialization.
- **Why this trade-off for the lab**:
  - Preserves strict microservice data ownership (zero cross-service SQL joins; all cross-service queries use REST APIs).
  - Keeps local Docker Compose and Stage 3 (`3 × t3.medium` EKS) CPU/memory and PVC overhead small compared to running 6 separate PostgreSQL servers.
  - Each service connects via its own `PGDATABASE` / `DATABASE_URL`, so splitting any database onto its own RDS instance later requires only a connection-string change.

### Engineering Controls
- **Shared package (`@educloud/common`)**: Centralizes structured JSON logging, `X-Request-Id` correlation, consistent JSON error shapes, `scrypt` password hashing, HS256 JWTs, `AbortSignal.timeout` HTTP client, `/health/live` + `/health/ready` endpoints, and graceful `SIGTERM`/`SIGINT` shutdown.
- **Container hardening**: Multi-stage builds with pinned tags (`node:20.18.1-alpine3.20`, `nginxinc/nginx-unprivileged:1.27.3-alpine`, `postgres:16.6-alpine3.20`), `NODE_ENV=production`, and non-root container execution (`USER node` / unprivileged Nginx on port `8080`).

---

## 2. API Contracts

All services expose `GET /health/live` and `GET /health/ready`.

- **API Gateway (`:3000`)**:
  - `GET /api/health/services` — aggregates readiness of all 6 downstream services
  - Routes `/api/users/*`, `/api/courses/*`, `/api/enrollments/*`, `/api/progress/*`, `/api/assessments/*`, `/api/notifications/*`
- **User Service (`:3001`)**:
  - `POST /api/users/register` (`{ name, email, password, role? }`) → `201 { created, user, token }`
  - `POST /api/users/login` (`{ email, password }`) → `200 { user, token }`
  - `GET /api/users/me` (Bearer) → `200 { user }`
  - `GET /api/users/:id`, `PUT /api/users/:id` (Bearer)
- **Course Service (`:3002`)**:
  - `GET /api/courses` → `200 { courses }`
  - `GET /api/courses/:id` → `200 { course: { ..., lessons } }`
  - `POST /api/courses` (Admin Bearer) → `201 { created, course }`
  - `POST /api/courses/:id/lessons` (Admin Bearer) → `201 { created, lesson }`
- **Enrollment Service (`:3003`)**:
  - `POST /api/enrollments` (Bearer, `{ courseId }`) → `201 { created, enrollment }`
  - `GET /api/enrollments` (Bearer) → `200 { enrollments }`
- **Progress Service (`:3004`)**:
  - `POST /api/progress/complete` (Bearer, `{ courseId, lessonId }`) → `201 { created, progress }`
  - `GET /api/progress` (Bearer, optional `?courseId=`) → `200 { studentId, courses }`
- **Assessment Service (`:3005`)**:
  - `GET /api/assessments/courses/:courseId` → `200 { courseId, quizzes }`
  - `POST /api/assessments/:quizId/submit` (Bearer, `{ answers }`) → `201 { created, result }`
  - `GET /api/assessments/results` (Bearer) → `200 { studentId, results }`
- **Notification Service (`:3006`)**:
  - `POST /api/notifications` (`{ userId, type, title, message }`) → `201 { created, notification }`
  - `GET /api/notifications` (Bearer) → `200 { userId, notifications }`
  - `PATCH /api/notifications/:id/read` (Bearer) → `200 { notification }`

---

## 3. Local Build, Run & Functional Acceptance Test

1. **Build and start all containers**:
   ```bash
   cd /vagrant/EduCloud/app
   cp .env.example .env
   docker compose up --build -d
   ```
2. **Run unit tests**:
   ```bash
   node --test /vagrant/EduCloud/app/tests/unit/common-and-domain.test.mjs
   ```
3. **Run the end-to-end acceptance test**:
   ```bash
   EDUCLOUD_BASE_URL=http://localhost:3000 node --test /vagrant/EduCloud/app/tests/e2e/acceptance.test.mjs
   ```

### Example `curl` End-to-End Student Journey
```bash
# 1. Register a student and capture JWT
TOKEN=$(curl -s -X POST http://localhost:3000/api/users/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Demo Learner","email":"learner1@educloud.local","password":"Password123!"}' | jq -r .token)

# 2. View course catalogue and enroll in Course 1
curl -s http://localhost:3000/api/courses | jq
curl -s -X POST http://localhost:3000/api/enrollments \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"courseId":1}' | jq

# 3. Complete Lesson 1
curl -s -X POST http://localhost:3000/api/progress/complete \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"courseId":1,"lessonId":1}' | jq

# 4. Fetch Quiz 1 and submit answers
curl -s http://localhost:3000/api/assessments/courses/1 | jq
curl -s -X POST http://localhost:3000/api/assessments/1/submit \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"answers":[1,0,2]}' | jq

# 5. View simulated in-app notifications
curl -s http://localhost:3000/api/notifications -H "Authorization: Bearer $TOKEN" | jq
```
