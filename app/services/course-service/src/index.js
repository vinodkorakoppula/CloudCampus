'use strict';

const {
  createLogger,
  createPool,
  initDatabaseWithRetry,
  createServiceApp,
  startServer,
  asyncHandler,
  requireAuth,
  requireRole,
  ValidationError,
  NotFoundError,
} = require('@educloud/common');

const SERVICE_NAME = 'course-service';
const PORT = Number(process.env.COURSE_SERVICE_PORT || process.env.PORT || 3002);
const logger = createLogger(SERVICE_NAME);
const pool = createPool('educloud_courses');

async function initDb(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS courses (
      id SERIAL PRIMARY KEY,
      code VARCHAR(32) UNIQUE NOT NULL,
      title VARCHAR(180) NOT NULL,
      description TEXT NOT NULL,
      instructor VARCHAR(120) NOT NULL,
      level VARCHAR(40) NOT NULL DEFAULT 'Beginner',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id SERIAL PRIMARY KEY,
      course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title VARCHAR(180) NOT NULL,
      summary TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 15,
      UNIQUE (course_id, position)
    );
  `);

  if (process.env.SEED_DEMO_DATA === 'true') {
    const existing = await db.query('SELECT COUNT(*)::int AS count FROM courses');
    if (existing.rows[0].count === 0) {
      const seedCourses = [
        {
          code: 'K8S-101',
          title: 'Kubernetes Fundamentals on Amazon EKS',
          description: 'Learn Pods, Deployments, Services, probes, and PodDisruptionBudgets.',
          instructor: 'Maya Lin',
          level: 'Beginner',
          lessons: [
            { title: 'Cluster Architecture & Worker Nodes', summary: 'Control plane, kubelet, and VPC CNI networking.', duration: 20 },
            { title: 'Deployments, Probes & Graceful Shutdown', summary: 'Liveness, readiness, and SIGTERM handling.', duration: 25 },
            { title: 'High Availability with PDBs & Topology Spread', summary: 'Keep workloads online during node drains.', duration: 20 },
          ],
        },
        {
          code: 'NODE-201',
          title: 'Cloud-Native Microservices with Node.js',
          description: 'Design resilient API Gateways, service boundaries, and PostgreSQL data ownership.',
          instructor: 'Liam Patel',
          level: 'Intermediate',
          lessons: [
            { title: 'API Gateway Routing & Timeouts', summary: 'Thin gateway pattern with correlation IDs.', duration: 15 },
            { title: 'Database Isolation per Microservice', summary: 'Schema boundaries and migration patterns.', duration: 25 },
            { title: 'Structured Logging & Error Contracts', summary: 'Consistent JSON errors and observability.', duration: 20 },
          ],
        },
        {
          code: 'EKS-301',
          title: 'Zero-Downtime EKS Cluster Upgrades',
          description: 'Plan and validate minor-version EKS control-plane and managed node-group upgrades.',
          instructor: 'Elena Brooks',
          level: 'Advanced',
          lessons: [
            { title: 'Pre-Upgrade API & Add-on Compatibility', summary: 'Version skew rules and deprecated API checks.', duration: 20 },
            { title: 'Control Plane & Add-on Sequencing', summary: 'Upgrading kube-proxy, CoreDNS, and VPC CNI.', duration: 25 },
            { title: 'One-Node-at-a-Time Maintenance Validation', summary: 'Measuring HTTP availability with k6.', duration: 30 },
          ],
        },
      ];

      for (const c of seedCourses) {
        const res = await db.query(
          `INSERT INTO courses (code, title, description, instructor, level)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [c.code, c.title, c.description, c.instructor, c.level]
        );
        const courseId = res.rows[0].id;
        for (let i = 0; i < c.lessons.length; i += 1) {
          const l = c.lessons[i];
          await db.query(
            `INSERT INTO lessons (course_id, position, title, summary, duration_minutes)
             VALUES ($1, $2, $3, $4, $5)`,
            [courseId, i + 1, l.title, l.summary, l.duration]
          );
        }
      }
    }
  }
}

const app = createServiceApp({
  serviceName: SERVICE_NAME,
  logger,
  readinessCheck: () => pool.query('SELECT 1'),
  mountRoutes: (router) => {
    router.get('/api/courses', asyncHandler(async (req, res) => {
      const result = await pool.query(`
        SELECT c.id, c.code, c.title, c.description, c.instructor, c.level, c.created_at,
               COUNT(l.id)::int AS lesson_count
        FROM courses c
        LEFT JOIN lessons l ON l.course_id = c.id
        GROUP BY c.id
        ORDER BY c.id ASC
      `);
      res.json({ courses: result.rows });
    }));

    router.get('/api/courses/:id', asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid course id');

      const courseRes = await pool.query(
        'SELECT id, code, title, description, instructor, level, created_at FROM courses WHERE id = $1',
        [id]
      );
      if (courseRes.rowCount === 0) throw new NotFoundError('Course not found');

      const lessonsRes = await pool.query(
        `SELECT id, course_id, position, title, summary, duration_minutes
         FROM lessons WHERE course_id = $1 ORDER BY position ASC`,
        [id]
      );

      res.json({ course: { ...courseRes.rows[0], lessons: lessonsRes.rows } });
    }));

    router.post('/api/courses', requireAuth(), requireRole('admin'), asyncHandler(async (req, res) => {
      const { code, title, description, instructor, level = 'Beginner', lessons = [] } = req.body || {};
      if (!code || !title || !description || !instructor) {
        throw new ValidationError('code, title, description, and instructor are required');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const courseRes = await client.query(
          `INSERT INTO courses (code, title, description, instructor, level)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, code, title, description, instructor, level, created_at`,
          [String(code).trim().toUpperCase(), String(title).trim(), String(description).trim(), String(instructor).trim(), String(level)]
        );
        const course = courseRes.rows[0];
        const insertedLessons = [];

        for (let i = 0; i < lessons.length; i += 1) {
          const l = lessons[i];
          if (!l || !l.title) throw new ValidationError('Each lesson must include a title');
          const lRes = await client.query(
            `INSERT INTO lessons (course_id, position, title, summary, duration_minutes)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, course_id, position, title, summary, duration_minutes`,
            [course.id, i + 1, String(l.title).trim(), String(l.summary || ''), Number(l.durationMinutes || 15)]
          );
          insertedLessons.push(lRes.rows[0]);
        }

        await client.query('COMMIT');
        res.status(201).json({ created: true, course: { ...course, lessons: insertedLessons } });
      } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505') {
          throw new ValidationError('Course code already exists');
        }
        throw err;
      } finally {
        client.release();
      }
    }));

    router.post('/api/courses/:id/lessons', requireAuth(), requireRole('admin'), asyncHandler(async (req, res) => {
      const courseId = Number(req.params.id);
      if (!Number.isInteger(courseId) || courseId <= 0) throw new ValidationError('Invalid course id');

      const { title, summary = '', durationMinutes = 15 } = req.body || {};
      if (!title) throw new ValidationError('title is required');

      const courseExists = await pool.query('SELECT id FROM courses WHERE id = $1', [courseId]);
      if (courseExists.rowCount === 0) throw new NotFoundError('Course not found');

      const posRes = await pool.query(
        'SELECT COALESCE(MAX(position), 0)::int + 1 AS next_pos FROM lessons WHERE course_id = $1',
        [courseId]
      );

      const result = await pool.query(
        `INSERT INTO lessons (course_id, position, title, summary, duration_minutes)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, course_id, position, title, summary, duration_minutes`,
        [courseId, posRes.rows[0].next_pos, String(title).trim(), String(summary), Number(durationMinutes)]
      );

      res.status(201).json({ created: true, lesson: result.rows[0] });
    }));
  },
});

async function start() {
  await initDatabaseWithRetry(pool, initDb, logger);
  startServer({
    app,
    port: PORT,
    serviceName: SERVICE_NAME,
    logger,
    onShutdown: () => pool.end(),
  });
}

if (require.main === module) {
  start().catch((err) => {
    logger.error('startup_failed', { error: err.message });
    process.exit(1);
  });
}

module.exports = { app, pool, initDb };
