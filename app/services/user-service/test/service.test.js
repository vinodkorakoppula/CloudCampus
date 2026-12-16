'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { app, pool } = require('../src');

describe('user-service unit tests', () => {
  it('serves /health/live and /health/ready when DB responds', async () => {
    const originalQuery = pool.query.bind(pool);
    pool.query = async () => ({ rows: [{ '?column?': 1 }], rowCount: 1 });
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const live = await fetch(`http://127.0.0.1:${port}/health/live`);
      assert.equal(live.status, 200);
      const ready = await fetch(`http://127.0.0.1:${port}/health/ready`);
      assert.equal(ready.status, 200);

      const badReg = await fetch(`http://127.0.0.1:${port}/api/users/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.com' }),
      });
      assert.equal(badReg.status, 400);

      const unauth = await fetch(`http://127.0.0.1:${port}/api/users/me`);
      assert.equal(unauth.status, 401);
    } finally {
      pool.query = originalQuery;
      server.close();
    }
  });
});
