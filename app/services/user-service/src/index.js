'use strict';

const {
  createLogger,
  createPool,
  initDatabaseWithRetry,
  createServiceApp,
  startServer,
  asyncHandler,
  hashPassword,
  verifyPassword,
  signToken,
  requireAuth,
  ValidationError,
  UnauthorizedError,
  NotFoundError,
  ConflictError,
} = require('@educloud/common');

const SERVICE_NAME = 'user-service';
const PORT = Number(process.env.USER_SERVICE_PORT || process.env.PORT || 3001);
const logger = createLogger(SERVICE_NAME);
const pool = createPool('educloud_users');

async function initDb(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(32) NOT NULL DEFAULT 'student',
      bio TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  if (process.env.SEED_DEMO_DATA === 'true') {
    const demoUsers = [
      {
        name: 'Demo Student',
        email: 'student@educloud.local',
        password: process.env.DEMO_STUDENT_PASSWORD || 'StudentDemo123!',
        role: 'student',
        bio: 'Cloud-native learner on EduCloud',
      },
      {
        name: 'Demo Admin',
        email: 'admin@educloud.local',
        password: process.env.DEMO_ADMIN_PASSWORD || 'AdminDemo123!',
        role: 'admin',
        bio: 'Platform administrator',
      },
    ];

    for (const user of demoUsers) {
      const existing = await db.query('SELECT id FROM users WHERE email = $1', [user.email]);
      if (existing.rowCount === 0) {
        await db.query(
          `INSERT INTO users (name, email, password_hash, role, bio)
           VALUES ($1, $2, $3, $4, $5)`,
          [user.name, user.email, hashPassword(user.password), user.role, user.bio]
        );
      }
    }
  }
}

function sanitizeUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    bio: row.bio,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const app = createServiceApp({
  serviceName: SERVICE_NAME,
  logger,
  readinessCheck: () => pool.query('SELECT 1'),
  mountRoutes: (router) => {
    router.post('/api/users/register', asyncHandler(async (req, res) => {
      const { name, email, password, role = 'student', bio = '' } = req.body || {};
      if (!name || !email || !password) {
        throw new ValidationError('name, email, and password are required');
      }
      if (String(password).length < 8) {
        throw new ValidationError('password must be at least 8 characters');
      }
      if (!['student', 'admin'].includes(role)) {
        throw new ValidationError('role must be student or admin');
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const existing = await pool.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
      if (existing.rowCount > 0) {
        throw new ConflictError('A user with that email already exists');
      }

      const result = await pool.query(
        `INSERT INTO users (name, email, password_hash, role, bio)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, email, role, bio, created_at, updated_at`,
        [String(name).trim(), normalizedEmail, hashPassword(password), role, String(bio)]
      );

      const user = sanitizeUser(result.rows[0]);
      const token = signToken(
        { sub: user.id, email: user.email, role: user.role, name: user.name },
        process.env.JWT_SECRET
      );

      res.status(201).json({ created: true, user, token });
    }));

    router.post('/api/users/login', asyncHandler(async (req, res) => {
      const { email, password } = req.body || {};
      if (!email || !password) {
        throw new ValidationError('email and password are required');
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const result = await pool.query(
        `SELECT id, name, email, password_hash, role, bio, created_at, updated_at
         FROM users WHERE email = $1`,
        [normalizedEmail]
      );

      if (result.rowCount === 0 || !verifyPassword(password, result.rows[0].password_hash)) {
        throw new UnauthorizedError('Invalid email or password');
      }

      const user = sanitizeUser(result.rows[0]);
      const token = signToken(
        { sub: user.id, email: user.email, role: user.role, name: user.name },
        process.env.JWT_SECRET
      );

      res.json({ user, token });
    }));

    router.get('/api/users/me', requireAuth(), asyncHandler(async (req, res) => {
      const result = await pool.query(
        `SELECT id, name, email, role, bio, created_at, updated_at
         FROM users WHERE id = $1`,
        [req.user.sub]
      );
      if (result.rowCount === 0) throw new NotFoundError('User not found');
      res.json({ user: sanitizeUser(result.rows[0]) });
    }));

    router.get('/api/users/:id', asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid user id');
      const result = await pool.query(
        `SELECT id, name, email, role, bio, created_at, updated_at
         FROM users WHERE id = $1`,
        [id]
      );
      if (result.rowCount === 0) throw new NotFoundError('User not found');
      res.json({ user: sanitizeUser(result.rows[0]) });
    }));

    router.put('/api/users/:id', requireAuth(), asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid user id');
      if (req.user.sub !== id && req.user.role !== 'admin') {
        throw new UnauthorizedError('You can only update your own profile');
      }

      const { name, bio } = req.body || {};
      if (name !== undefined && !String(name).trim()) {
        throw new ValidationError('name cannot be empty');
      }

      const result = await pool.query(
        `UPDATE users
         SET name = COALESCE($1, name),
             bio = COALESCE($2, bio),
             updated_at = NOW()
         WHERE id = $3
         RETURNING id, name, email, role, bio, created_at, updated_at`,
        [name !== undefined ? String(name).trim() : null, bio !== undefined ? String(bio) : null, id]
      );
      if (result.rowCount === 0) throw new NotFoundError('User not found');
      res.json({ user: sanitizeUser(result.rows[0]) });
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
