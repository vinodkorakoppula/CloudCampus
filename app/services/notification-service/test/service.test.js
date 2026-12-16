'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { signToken } = require('@educloud/common');
const { app, pool } = require('../src');

describe('notification-service unit tests', () => {
  it('validates notification payload and lists notifications for authenticated user', async () => {
    process.env.JWT_SECRET = 'unit-test-secret';
    const originalQuery = pool.query.bind(pool);
    pool.query = async () => ({
      rows: [{ id: 1, user_id: 4, type: 'INFO', title: 'Welcome', message: 'Hi', is_read: false }],
      rowCount: 1,
    });
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const bad = await fetch(`http://127.0.0.1:${port}/api/notifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 0 }),
      });
      assert.equal(bad.status, 400);

      const token = signToken({ sub: 4, role: 'student' }, 'unit-test-secret', 60);
      const res = await fetch(`http://127.0.0.1:${port}/api/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).notifications.length, 1);
    } finally {
      pool.query = originalQuery;
      server.close();
    }
  });
});
