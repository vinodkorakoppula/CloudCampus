'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { app, gradeQuizSubmission } = require('../src');

describe('assessment-service unit tests', () => {
  it('grades quiz submissions accurately', () => {
    const res = gradeQuizSubmission(
      [{ id: 1, correct_option_index: 2 }, { id: 2, correct_option_index: 0 }],
      [2, 0]
    );
    assert.equal(res.scorePercent, 100);
    assert.equal(res.passed, true);
  });

  it('validates courseId parameter on GET /api/assessments/courses/:courseId', async () => {
    const server = app.listen(0);
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/assessments/courses/not-a-number`);
      assert.equal(res.status, 400);
    } finally {
      server.close();
    }
  });
});
