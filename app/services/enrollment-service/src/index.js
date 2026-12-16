'use strict';

const {
  createLogger,
  createPool,
  initDatabaseWithRetry,
  createServiceApp,
  startServer,
  asyncHandler,
  requestJson,
  notifyUser,
  requireAuth,
  ValidationError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} = require('@educloud/common');

const SERVICE_NAME = 'enrollment-service';
const PORT = Number(process.env.ENROLLMENT_SERVICE_PORT || process.env.PORT || 3003);
const COURSE_SERVICE_URL = (process.env.COURSE_SERVICE_URL || 'http://course-service:3002').replace(/\/+$/, '');

const logger = createLogger(SERVICE_NAME);
const pool = createPool('educloud_enrollments');

async function initDb(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS enrollments (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL,
      course_id INTEGER NOT NULL,
      course_title VARCHAR(180) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (student_id, course_id)
    );
  `);
}

const app = createServiceApp({
  serviceName: SERVICE_NAME,
  logger,
  readinessCheck: () => pool.query('SELECT 1'),
  mountRoutes: (router) => {
    router.post('/api/enrollments', requireAuth(), asyncHandler(async (req, res) => {
      const studentId = Number(req.body?.studentId || req.user.sub);
      const courseId = Number(req.body?.courseId);
      if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(courseId) || courseId <= 0) {
        throw new ValidationError('Valid studentId and courseId are required');
      }
      if (req.user.sub !== studentId && req.user.role !== 'admin') {
        throw new ForbiddenError('Cannot enroll another student');
      }

      const coursePayload = await requestJson(`${COURSE_SERVICE_URL}/api/courses/${courseId}`, {
        requestId: req.requestId,
      });
      const course = coursePayload?.course;
      if (!course) throw new NotFoundError('Course not found');

      const existing = await pool.query(
        'SELECT id FROM enrollments WHERE student_id = $1 AND course_id = $2',
        [studentId, courseId]
      );
      if (existing.rowCount > 0) {
        throw new ConflictError('Student is already enrolled in this course');
      }

      const result = await pool.query(
        `INSERT INTO enrollments (student_id, course_id, course_title)
         VALUES ($1, $2, $3)
         RETURNING id, student_id, course_id, course_title, status, enrolled_at`,
        [studentId, courseId, course.title]
      );

      await notifyUser({
        userId: studentId,
        type: 'ENROLLMENT',
        title: 'Course Enrollment Confirmed',
        message: `You are now enrolled in "${course.title}".`,
        requestId: req.requestId,
        logger,
      });

      res.status(201).json({ created: true, enrollment: result.rows[0] });
    }));

    router.get('/api/enrollments', requireAuth(), asyncHandler(async (req, res) => {
      const studentId = Number(req.query.studentId || req.user.sub);
      if (!Number.isInteger(studentId) || studentId <= 0) {
        throw new ValidationError('Valid studentId is required');
      }

      const result = await pool.query(
        `SELECT id, student_id, course_id, course_title, status, enrolled_at
         FROM enrollments
         WHERE student_id = $1
         ORDER BY enrolled_at DESC`,
        [studentId]
      );

      res.json({ enrollments: result.rows });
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
