'use strict';

const {
  createLogger,
  createServiceApp,
  startServer,
  asyncHandler,
  requestJson,
} = require('@educloud/common');

const SERVICE_NAME = 'api-gateway';
const PORT = Number(process.env.GATEWAY_PORT || process.env.PORT || 3000);
const logger = createLogger(SERVICE_NAME);

const SERVICE_ROUTES = [
  { name: 'user-service', prefix: '/api/users', envVar: 'USER_SERVICE_URL', fallback: 'http://user-service:3001' },
  { name: 'course-service', prefix: '/api/courses', envVar: 'COURSE_SERVICE_URL', fallback: 'http://course-service:3002' },
  { name: 'enrollment-service', prefix: '/api/enrollments', envVar: 'ENROLLMENT_SERVICE_URL', fallback: 'http://enrollment-service:3003' },
  { name: 'progress-service', prefix: '/api/progress', envVar: 'PROGRESS_SERVICE_URL', fallback: 'http://progress-service:3004' },
  { name: 'assessment-service', prefix: '/api/assessments', envVar: 'ASSESSMENT_SERVICE_URL', fallback: 'http://assessment-service:3005' },
  { name: 'notification-service', prefix: '/api/notifications', envVar: 'NOTIFICATION_SERVICE_URL', fallback: 'http://notification-service:3006' },
];

function getTargetUrl(route) {
  return (process.env[route.envVar] || route.fallback).replace(/\/+$/, '');
}

const app = createServiceApp({
  serviceName: SERVICE_NAME,
  logger,
  mountRoutes: (router) => {
    router.get('/api/health/services', asyncHandler(async (req, res) => {
      const checks = await Promise.all(
        SERVICE_ROUTES.map(async (route) => {
          const baseUrl = getTargetUrl(route);
          try {
            const data = await requestJson(`${baseUrl}/health/ready`, {
              requestId: req.requestId,
              timeoutMs: 2000,
            });
            return { service: route.name, status: data.status || 'ready' };
          } catch (err) {
            return { service: route.name, status: 'unavailable', error: err.message };
          }
        })
      );
      const allReady = checks.every((c) => c.status === 'ready');
      res.status(allReady ? 200 : 503).json({ gateway: 'ready', services: checks });
    }));

    for (const route of SERVICE_ROUTES) {
      router.use(
        route.prefix,
        asyncHandler(async (req, res) => {
          const targetBase = getTargetUrl(route);
          const targetUrl = `${targetBase}${req.originalUrl}`;
          const headers = {};
          if (req.header('authorization')) {
            headers.authorization = req.header('authorization');
          }

          const hasBody = !['GET', 'HEAD', 'DELETE'].includes(req.method) &&
            req.body &&
            Object.keys(req.body).length > 0;

          const data = await requestJson(targetUrl, {
            method: req.method,
            headers,
            body: hasBody ? req.body : undefined,
            requestId: req.requestId,
          });

          const statusCode = req.method === 'POST' && data && data.created ? 201 : 200;
          res.status(statusCode).json(data);
        })
      );
    }
  },
});

if (require.main === module) {
  startServer({ app, port: PORT, serviceName: SERVICE_NAME, logger });
}

module.exports = { app, SERVICE_ROUTES };
