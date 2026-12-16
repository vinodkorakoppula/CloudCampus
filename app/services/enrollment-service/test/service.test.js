'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { signToken } = require('@educloud/common');
const { app, pool } = require('../src');

describe('enrollment-service unit tests', () => {
  it('enforces Bearer auth and returns student enrollments', async () => {
    process.env.JWT_SECRET = 'unit-test-secret';
    const originalQuery = pool.query.bind(pool);
    pool.query = async () => ({
      rows: [{ id: 1, student_id: 5, course_id: 1, course_title: 'K8S-101' }],
      rowCount: 1,
    });
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/api/enrollments`);
      assert.equal(unauth.status, 401);

      const token = signToken({ sub: 5, role: 'student' }, 'unit-test-secret', 60);
      const res = await fetch(`http://127.0.0.1:${port}/api/enrollments`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.enrollments.length, 1);
    } finally {
      pool.query = originalQuery;
      server.close();
    }
  });
});
