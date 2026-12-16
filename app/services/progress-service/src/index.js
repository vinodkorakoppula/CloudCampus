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
  ForbiddenError,
  NotFoundError,
} = require('@educloud/common');

const SERVICE_NAME = 'progress-service';
const PORT = Number(process.env.PROGRESS_SERVICE_PORT || process.env.PORT || 3004);
const COURSE_SERVICE_URL = (process.env.COURSE_SERVICE_URL || 'http://course-service:3002').replace(/\/+$/, '');
const ENROLLMENT_SERVICE_URL = (process.env.ENROLLMENT_SERVICE_URL || 'http://enrollment-service:3003').replace(/\/+$/, '');

const logger = createLogger(SERVICE_NAME);
const pool = createPool('educloud_progress');

async function initDb(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS lesson_progress (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL,
      course_id INTEGER NOT NULL,
      lesson_id INTEGER NOT NULL,
      completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (student_id, course_id, lesson_id)
    );
  `);
}

const app = createServiceApp({
  serviceName: SERVICE_NAME,
  logger,
  readinessCheck: () => pool.query('SELECT 1'),
  mountRoutes: (router) => {
    router.post('/api/progress/complete', requireAuth(), asyncHandler(async (req, res) => {
      const studentId = Number(req.body?.studentId || req.user.sub);
      const courseId = Number(req.body?.courseId);
      const lessonId = Number(req.body?.lessonId);

      if (!Number.isInteger(studentId) || studentId <= 0 ||
          !Number.isInteger(courseId) || courseId <= 0 ||
          !Number.isInteger(lessonId) || lessonId <= 0) {
        throw new ValidationError('Valid studentId, courseId, and lessonId are required');
      }
      if (req.user.sub !== studentId && req.user.role !== 'admin') {
        throw new ForbiddenError('Cannot record progress for another student');
      }

      const authHeader = req.header('authorization');
      const enrollmentsData = await requestJson(
        `${ENROLLMENT_SERVICE_URL}/api/enrollments?studentId=${studentId}`,
        { headers: authHeader ? { authorization: authHeader } : {}, requestId: req.requestId }
      );
      const enrolled = (enrollmentsData?.enrollments || []).some((e) => e.course_id === courseId);
      if (!enrolled) {
        throw new ForbiddenError('Student must be enrolled in the course before completing lessons');
      }

      const courseData = await requestJson(`${COURSE_SERVICE_URL}/api/courses/${courseId}`, {
        requestId: req.requestId,
      });
      const lessons = courseData?.course?.lessons || [];
      const targetLesson = lessons.find((l) => l.id === lessonId);
      if (!targetLesson) {
        throw new NotFoundError('Lesson not found in the specified course');
      }

      await pool.query(
        `INSERT INTO lesson_progress (student_id, course_id, lesson_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (student_id, course_id, lesson_id) DO NOTHING`,
        [studentId, courseId, lessonId]
      );

      const completedRes = await pool.query(
        `SELECT lesson_id, completed_at FROM lesson_progress
         WHERE student_id = $1 AND course_id = $2
         ORDER BY completed_at ASC`,
        [studentId, courseId]
      );

      const completedCount = completedRes.rowCount;
      const totalLessons = lessons.length || 1;
      const percentage = Math.round((completedCount / totalLessons) * 100);

      await notifyUser({
        userId: studentId,
        type: 'PROGRESS',
        title: 'Lesson Completed',
        message: `Completed "${targetLesson.title}" (${completedCount}/${totalLessons} lessons, ${percentage}%).`,
        requestId: req.requestId,
        logger,
      });

      res.status(201).json({
        created: true,
        progress: {
          studentId,
          courseId,
          completedLessons: completedRes.rows.map((r) => r.lesson_id),
          completedCount,
          totalLessons,
          percentage,
        },
      });
    }));

    router.get('/api/progress', requireAuth(), asyncHandler(async (req, res) => {
      const studentId = Number(req.query.studentId || req.user.sub);
      if (!Number.isInteger(studentId) || studentId <= 0) {
        throw new ValidationError('Valid studentId is required');
      }
      if (req.user.sub !== studentId && req.user.role !== 'admin') {
        throw new ForbiddenError('Cannot view another student progress');
      }

      const courseId = req.query.courseId ? Number(req.query.courseId) : null;
      if (req.query.courseId && (!Number.isInteger(courseId) || courseId <= 0)) {
        throw new ValidationError('Invalid courseId');
      }

      const query = courseId
        ? `SELECT course_id, lesson_id, completed_at FROM lesson_progress
           WHERE student_id = $1 AND course_id = $2 ORDER BY completed_at ASC`
        : `SELECT course_id, lesson_id, completed_at FROM lesson_progress
           WHERE student_id = $1 ORDER BY course_id ASC, completed_at ASC`;
      const params = courseId ? [studentId, courseId] : [studentId];
      const rows = (await pool.query(query, params)).rows;

      const byCourse = {};
      for (const row of rows) {
        if (!byCourse[row.course_id]) {
          byCourse[row.course_id] = { courseId: row.course_id, completedLessonIds: [], completedCount: 0 };
        }
        byCourse[row.course_id].completedLessonIds.push(row.lesson_id);
        byCourse[row.course_id].completedCount += 1;
      }

      res.json({ studentId, courses: Object.values(byCourse) });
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
