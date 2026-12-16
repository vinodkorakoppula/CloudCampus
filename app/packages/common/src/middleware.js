'use strict';

const crypto = require('crypto');
const { AppError } = require('./errors');

/**
 * Wrap async route handlers so rejected promises flow to Express error middleware.
 */
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/**
 * Attach or propagate X-Request-Id and emit structured HTTP access logs.
 */
function requestContext(logger) {
  return (req, res, next) => {
    const requestId = req.header('x-request-id') || crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);

    const startedAt = Date.now();
    res.on('finish', () => {
      if (req.path === '/health/live' || req.path === '/health/ready') return;
      logger.info('http_request', {
        requestId,
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });

    next();
  };
}

/**
 * Consistent JSON 404 handler.
 */
function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} not found`,
      requestId: req.requestId,
    },
  });
}

/**
 * Consistent JSON error handler.
 */
function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    const statusCode = err instanceof AppError ? err.statusCode : err.statusCode || 500;
    const code = err instanceof AppError ? err.code : 'INTERNAL_ERROR';
    const message = statusCode >= 500 && !(err instanceof AppError)
      ? 'Internal server error'
      : err.message;

    if (statusCode >= 500) {
      logger.error('unhandled_error', {
        requestId: req.requestId,
        code,
        message: err.message,
        stack: err.stack,
      });
    }

    res.status(statusCode).json({
      error: {
        code,
        message,
        ...(err.details ? { details: err.details } : {}),
        requestId: req.requestId,
      },
    });
  };
}

module.exports = {
  asyncHandler,
  requestContext,
  notFoundHandler,
  errorHandler,
};
