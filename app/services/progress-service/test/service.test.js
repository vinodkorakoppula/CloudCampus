'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { signToken } = require('@educloud/common');
const { app, pool } = require('../src');

describe('progress-service unit tests', () => {
  it('groups completed lessons by course for authenticated student', async () => {
    process.env.JWT_SECRET = 'unit-test-secret';
    const originalQuery = pool.query.bind(pool);
    pool.query = async () => ({
      rows: [{ course_id: 1, lesson_id: 2, completed_at: new Date().toISOString() }],
      rowCount: 1,
    });
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const token = signToken({ sub: 9, role: 'student' }, 'unit-test-secret', 60);
      const res = await fetch(`http://127.0.0.1:${port}/api/progress`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.courses[0].completedCount, 1);
    } finally {
      pool.query = originalQuery;
      server.close();
    }
  });
});
