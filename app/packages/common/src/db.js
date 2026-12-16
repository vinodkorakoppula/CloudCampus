'use strict';

const { Pool } = require('pg');

/**
 * Create a PostgreSQL connection pool from DATABASE_URL or discrete PG* env vars.
 */
function createPool(defaultDbName) {
  const connectionString = process.env.DATABASE_URL;
  const ssl = process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : false;

  if (connectionString) {
    return new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      ssl,
    });
  }

  return new Pool({
    host: process.env.PGHOST || 'postgres',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || defaultDbName,
    user: process.env.PGUSER || 'educloud',
    password: process.env.PGPASSWORD,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    ssl,
  });
}

/**
 * Retry database initialization briefly so containers booting alongside Postgres wait cleanly.
 */
async function initDatabaseWithRetry(pool, initFn, logger, maxAttempts = 15, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      await initFn(pool);
      logger.info('database_initialized', { attempt });
      return;
    } catch (err) {
      logger.warn('database_init_retry', { attempt, maxAttempts, error: err.message });
      if (attempt === maxAttempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

module.exports = { createPool, initDatabaseWithRetry };
