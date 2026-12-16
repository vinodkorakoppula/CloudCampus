'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { app, pool } = require('../src');

describe('course-service unit tests', () => {
  it('lists courses and enforces admin auth on creation', async () => {
    const originalQuery = pool.query.bind(pool);
    pool.query = async (sql) => {
      if (String(sql).includes('FROM courses c')) {
        return { rows: [{ id: 1, code: 'K8S-101', title: 'Kubernetes', lesson_count: 3 }], rowCount: 1 };
      }
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    };
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/courses`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.courses.length, 1);

      const unauthCreate = await fetch(`http://127.0.0.1:${port}/api/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'NEW', title: 'Test' }),
      });
      assert.equal(unauthCreate.status, 401);
    } finally {
      pool.query = originalQuery;
      server.close();
    }
  });
});
