'use strict';

const express = require('express');
const { requestContext, notFoundHandler, errorHandler } = require('./middleware');

/**
 * Create a standardized Express app with health probes, correlation logging, and error handling.
 */
function createServiceApp({ serviceName, logger, readinessCheck, mountRoutes }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(requestContext(logger));

  app.get('/health/live', (req, res) => {
    res.status(200).json({ status: 'alive', service: serviceName });
  });

  app.get('/health/ready', async (req, res) => {
    try {
      if (readinessCheck) await readinessCheck();
      res.status(200).json({ status: 'ready', service: serviceName });
    } catch (err) {
      logger.warn('readiness_check_failed', { error: err.message });
      res.status(503).json({ status: 'not_ready', service: serviceName, error: err.message });
    }
  });

  mountRoutes(app);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}

/**
 * Start HTTP server with graceful SIGTERM / SIGINT shutdown.
 */
function startServer({ app, port, serviceName, logger, onShutdown }) {
  const server = app.listen(port, () => {
    logger.info('server_started', { service: serviceName, port });
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutdown_initiated', { signal });

    const forceTimer = setTimeout(() => {
      logger.error('shutdown_forced_timeout');
      process.exit(1);
    }, Number(process.env.SHUTDOWN_TIMEOUT_MS || 10000));
    forceTimer.unref();

    server.close(async (closeErr) => {
      if (closeErr) logger.error('server_close_error', { error: closeErr.message });
      try {
        if (onShutdown) await onShutdown();
        logger.info('shutdown_complete');
        process.exit(closeErr ? 1 : 0);
      } catch (err) {
        logger.error('cleanup_error', { error: err.message });
        process.exit(1);
      }
    });
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

module.exports = { createServiceApp, startServer };
