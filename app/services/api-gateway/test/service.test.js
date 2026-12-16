'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { app, SERVICE_ROUTES } = require('../src');

describe('api-gateway unit tests', () => {
  it('defines routes for all six microservices', () => {
    assert.equal(SERVICE_ROUTES.length, 6);
    assert.deepEqual(
      SERVICE_ROUTES.map((r) => r.name),
      [
        'user-service',
        'course-service',
        'enrollment-service',
        'progress-service',
        'assessment-service',
        'notification-service',
      ]
    );
  });

  it('responds 200 on /health/live and /health/ready', async () => {
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const live = await fetch(`http://127.0.0.1:${port}/health/live`);
      assert.equal(live.status, 200);
      assert.equal((await live.json()).service, 'api-gateway');

      const ready = await fetch(`http://127.0.0.1:${port}/health/ready`);
      assert.equal(ready.status, 200);
      assert.equal((await ready.json()).status, 'ready');
    } finally {
      server.close();
    }
  });
});
