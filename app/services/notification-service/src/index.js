'use strict';

const {
  createLogger,
  createPool,
  initDatabaseWithRetry,
  createServiceApp,
  startServer,
  asyncHandler,
  requireAuth,
  ValidationError,
  ForbiddenError,
  NotFoundError,
} = require('@educloud/common');

const SERVICE_NAME = 'notification-service';
const PORT = Number(process.env.NOTIFICATION_SERVICE_PORT || process.env.PORT || 3006);
const logger = createLogger(SERVICE_NAME);
const pool = createPool('educloud_notifications');

async function initDb(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      type VARCHAR(40) NOT NULL,
      title VARCHAR(180) NOT NULL,
      message TEXT NOT NULL,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

const app = createServiceApp({
  serviceName: SERVICE_NAME,
  logger,
  readinessCheck: () => pool.query('SELECT 1'),
  mountRoutes: (router) => {
    // Simulated in-app notifications only (no external email delivery).
    router.post('/api/notifications', asyncHandler(async (req, res) => {
      const { userId, type = 'INFO', title, message } = req.body || {};
      const parsedUserId = Number(userId);
      if (!Number.isInteger(parsedUserId) || parsedUserId <= 0 || !title || !message) {
        throw new ValidationError('Valid userId, title, and message are required');
      }

      const result = await pool.query(
        `INSERT INTO notifications (user_id, type, title, message)
         VALUES ($1, $2, $3, $4)
         RETURNING id, user_id, type, title, message, is_read, created_at`,
        [parsedUserId, String(type).trim().toUpperCase(), String(title).trim(), String(message).trim()]
      );

      res.status(201).json({ created: true, notification: result.rows[0] });
    }));

    router.get('/api/notifications', requireAuth(), asyncHandler(async (req, res) => {
      const userId = Number(req.query.userId || req.user.sub);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new ValidationError('Valid userId is required');
      }
      if (req.user.sub !== userId && req.user.role !== 'admin') {
        throw new ForbiddenError('Cannot view notifications for another user');
      }

      const rows = (await pool.query(
        `SELECT id, user_id, type, title, message, is_read, created_at
         FROM notifications
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 50`,
        [userId]
      )).rows;

      res.json({ userId, notifications: rows });
    }));

    router.patch('/api/notifications/:id/read', requireAuth(), asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid notification id');

      const result = await pool.query(
        `UPDATE notifications
         SET is_read = TRUE
         WHERE id = $1 AND (user_id = $2 OR $3 = 'admin')
         RETURNING id, user_id, type, title, message, is_read, created_at`,
        [id, req.user.sub, req.user.role]
      );
      if (result.rowCount === 0) throw new NotFoundError('Notification not found');
      res.json({ notification: result.rows[0] });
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
