# EduCloud Application (Stage 2)

Cloud-native Learning Management Platform composed of a React frontend, an Express API Gateway, six independent Node.js microservices, and isolated logical PostgreSQL databases per service.

## Services & Ports

| Component | Port | Database | Purpose |
| :--- | :--- | :--- | :--- |
| `frontend` | `8080` | — | React UI served by non-root Nginx, proxying `/api/*` |
| `api-gateway` | `3000` | — | Single API entry point, correlation IDs, timeouts |
| `user-service` | `3001` | `educloud_users` | Registration, JWT login, user profiles |
| `course-service` | `3002` | `educloud_courses` | Course catalogue, metadata, lessons |
| `enrollment-service` | `3003` | `educloud_enrollments` | Student course enrollments |
| `progress-service` | `3004` | `educloud_progress` | Lesson completion & percentage progress |
| `assessment-service` | `3005` | `educloud_assessments` | Sample quizzes, scoring, results |
| `notification-service` | `3006` | `educloud_notifications` | Simulated in-app notifications |

## Quick Start (Docker Compose)

```bash
cd /vagrant/EduCloud/app
cp .env.example .env
docker compose up --build -d
```

- Open the UI: `http://localhost:8080`
- Gateway service health: `curl http://localhost:3000/api/health/services`

## Tests

- **Unit tests** (no running containers required):
  ```bash
  node --test tests/unit/common-and-domain.test.mjs
  ```
- **Functional acceptance test** (against running Docker Compose stack):
  ```bash
  EDUCLOUD_BASE_URL=http://localhost:3000 node --test tests/e2e/acceptance.test.mjs
  ```

See [stage-2-application-guide.md](file:///vagrant/EduCloud/docs/stage-2-application-guide.md) for the architecture diagram, API contracts, and example `curl` user journey.
