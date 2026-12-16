'use strict';

const {
  createLogger,
  createPool,
  initDatabaseWithRetry,
  createServiceApp,
  startServer,
  asyncHandler,
  notifyUser,
  requireAuth,
  ValidationError,
  ForbiddenError,
  NotFoundError,
} = require('@educloud/common');
const { PASS_THRESHOLD_PERCENT, gradeQuizSubmission } = require('./grading');

const SERVICE_NAME = 'assessment-service';
const PORT = Number(process.env.ASSESSMENT_SERVICE_PORT || process.env.PORT || 3005);

const logger = createLogger(SERVICE_NAME);
const pool = createPool('educloud_assessments');

async function initDb(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS quizzes (
      id SERIAL PRIMARY KEY,
      course_id INTEGER NOT NULL,
      title VARCHAR(180) NOT NULL,
      passing_score INTEGER NOT NULL DEFAULT 70,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS quiz_questions (
      id SERIAL PRIMARY KEY,
      quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      options JSONB NOT NULL,
      correct_option_index INTEGER NOT NULL,
      UNIQUE (quiz_id, position)
    );

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id SERIAL PRIMARY KEY,
      quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL,
      course_id INTEGER NOT NULL,
      correct_count INTEGER NOT NULL,
      total_questions INTEGER NOT NULL,
      score_percent INTEGER NOT NULL,
      passed BOOLEAN NOT NULL,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  if (process.env.SEED_DEMO_DATA === 'true') {
    const existing = await db.query('SELECT COUNT(*)::int AS count FROM quizzes');
    if (existing.rows[0].count === 0) {
      const seedQuizzes = [
        {
          courseId: 1,
          title: 'Kubernetes Fundamentals Checkpoint',
          questions: [
            {
              prompt: 'Which Kubernetes object ensures a minimum number of pods remain available during voluntary drains?',
              options: ['ConfigMap', 'PodDisruptionBudget', 'DaemonSet', 'Ingress'],
              correctIndex: 1,
            },
            {
              prompt: 'Which probe tells Kubernetes whether a pod should receive Service traffic?',
              options: ['readinessProbe', 'livenessProbe', 'startupCommand', 'initProbe'],
              correctIndex: 0,
            },
            {
              prompt: 'Which signal does Kubernetes send first when terminating a pod gracefully?',
              options: ['SIGKILL', 'SIGHUP', 'SIGTERM', 'SIGSTOP'],
              correctIndex: 2,
            },
          ],
        },
        {
          courseId: 2,
          title: 'Microservices Architecture Quiz',
          questions: [
            {
              prompt: 'What is the primary responsibility of an API Gateway in EduCloud?',
              options: ['Storing all database tables', 'Routing requests and applying timeouts', 'Running batch SQL joins', 'Managing EC2 AMIs'],
              correctIndex: 1,
            },
            {
              prompt: 'Which header helps trace a single request across multiple microservices?',
              options: ['X-Request-Id', 'Cache-Control', 'Accept-Encoding', 'ETag'],
              correctIndex: 0,
            },
          ],
        },
        {
          courseId: 3,
          title: 'EKS Upgrade Readiness Quiz',
          questions: [
            {
              prompt: 'How many minor Kubernetes versions should an EKS cluster upgrade at one time?',
              options: ['One minor version', 'Two minor versions', 'Three minor versions', 'Any version directly'],
              correctIndex: 0,
            },
            {
              prompt: 'Which EKS add-on provides cluster DNS resolution inside kube-system?',
              options: ['kube-proxy', 'CoreDNS', 'aws-ebs-csi-driver', 'Metrics Server'],
              correctIndex: 1,
            },
          ],
        },
      ];

      for (const q of seedQuizzes) {
        const quizRes = await db.query(
          `INSERT INTO quizzes (course_id, title, passing_score) VALUES ($1, $2, $3) RETURNING id`,
          [q.courseId, q.title, PASS_THRESHOLD_PERCENT]
        );
        const quizId = quizRes.rows[0].id;
        for (let i = 0; i < q.questions.length; i += 1) {
          const item = q.questions[i];
          await db.query(
            `INSERT INTO quiz_questions (quiz_id, position, prompt, options, correct_option_index)
             VALUES ($1, $2, $3, $4::jsonb, $5)`,
            [quizId, i + 1, item.prompt, JSON.stringify(item.options), item.correctIndex]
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
    router.get('/api/assessments/courses/:courseId', asyncHandler(async (req, res) => {
      const courseId = Number(req.params.courseId);
      if (!Number.isInteger(courseId) || courseId <= 0) {
        throw new ValidationError('Invalid courseId');
      }

      const quizzes = (await pool.query(
        'SELECT id, course_id, title, passing_score FROM quizzes WHERE course_id = $1 ORDER BY id ASC',
        [courseId]
      )).rows;

      const enriched = [];
      for (const quiz of quizzes) {
        const questions = (await pool.query(
          `SELECT id, position, prompt, options
           FROM quiz_questions WHERE quiz_id = $1 ORDER BY position ASC`,
          [quiz.id]
        )).rows;
        enriched.push({ ...quiz, questions });
      }

      res.json({ courseId, quizzes: enriched });
    }));

    router.post('/api/assessments/:quizId/submit', requireAuth(), asyncHandler(async (req, res) => {
      const quizId = Number(req.params.quizId);
      if (!Number.isInteger(quizId) || quizId <= 0) throw new ValidationError('Invalid quizId');

      const studentId = Number(req.body?.studentId || req.user.sub);
      if (req.user.sub !== studentId && req.user.role !== 'admin') {
        throw new ForbiddenError('Cannot submit quiz for another student');
      }

      const { answers } = req.body || {};
      if (!answers || (typeof answers !== 'object')) {
        throw new ValidationError('answers array or map is required');
      }

      const quizRes = await pool.query(
        'SELECT id, course_id, title, passing_score FROM quizzes WHERE id = $1',
        [quizId]
      );
      if (quizRes.rowCount === 0) throw new NotFoundError('Quiz not found');
      const quiz = quizRes.rows[0];

      const questions = (await pool.query(
        `SELECT id, position, correct_option_index
         FROM quiz_questions WHERE quiz_id = $1 ORDER BY position ASC`,
        [quizId]
      )).rows;

      const graded = gradeQuizSubmission(questions, answers);

      const attemptRes = await pool.query(
        `INSERT INTO quiz_attempts (quiz_id, student_id, course_id, correct_count, total_questions, score_percent, passed)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, quiz_id, student_id, course_id, correct_count, total_questions, score_percent, passed, submitted_at`,
        [quizId, studentId, quiz.course_id, graded.correctCount, graded.totalQuestions, graded.scorePercent, graded.passed]
      );

      await notifyUser({
        userId: studentId,
        type: 'ASSESSMENT',
        title: graded.passed ? 'Quiz Passed' : 'Quiz Attempt Recorded',
        message: `Scored ${graded.scorePercent}% (${graded.correctCount}/${graded.totalQuestions}) on "${quiz.title}".`,
        requestId: req.requestId,
        logger,
      });

      res.status(201).json({ created: true, result: attemptRes.rows[0] });
    }));

    router.get('/api/assessments/results', requireAuth(), asyncHandler(async (req, res) => {
      const studentId = Number(req.query.studentId || req.user.sub);
      if (!Number.isInteger(studentId) || studentId <= 0) {
        throw new ValidationError('Valid studentId is required');
      }
      if (req.user.sub !== studentId && req.user.role !== 'admin') {
        throw new ForbiddenError('Cannot view another student results');
      }

      const rows = (await pool.query(
        `SELECT a.id, a.quiz_id, q.title AS quiz_title, a.course_id, a.correct_count,
                a.total_questions, a.score_percent, a.passed, a.submitted_at
         FROM quiz_attempts a
         JOIN quizzes q ON q.id = a.quiz_id
         WHERE a.student_id = $1
         ORDER BY a.submitted_at DESC`,
        [studentId]
      )).rows;

      res.json({ studentId, results: rows });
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

module.exports = { app, pool, initDb, gradeQuizSubmission };
