import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { hashPassword, verifyPassword, signToken, verifyToken } = require('../../packages/common/src/auth.js');
const { ValidationError, UnauthorizedError, NotFoundError } = require('../../packages/common/src/errors.js');
const { gradeQuizSubmission } = require('../../services/assessment-service/src/grading.js');

describe('Auth utilities (@educloud/common)', () => {
  it('hashes and verifies passwords with per-user salts', () => {
    const hash1 = hashPassword('MySecretPass123!');
    const hash2 = hashPassword('MySecretPass123!');
    assert.notEqual(hash1, hash2);
    assert.equal(verifyPassword('MySecretPass123!', hash1), true);
    assert.equal(verifyPassword('WrongPassword', hash1), false);
  });

  it('signs and verifies HS256 JWT tokens', () => {
    const secret = 'unit_test_secret_value';
    const token = signToken({ sub: 42, email: 'stu@educloud.local', role: 'student' }, secret, 300);
    const decoded = verifyToken(token, secret);
    assert.equal(decoded.sub, 42);
    assert.equal(decoded.email, 'stu@educloud.local');
    assert.equal(decoded.role, 'student');
  });

  it('rejects tampered or expired tokens', () => {
    const secret = 'unit_test_secret_value';
    const token = signToken({ sub: 1 }, secret, 300);
    const tampered = `${token.slice(0, -4)}xxxx`;
    assert.throws(() => verifyToken(tampered, secret), UnauthorizedError);

    const expired = signToken({ sub: 1 }, secret, -10);
    assert.throws(() => verifyToken(expired, secret), UnauthorizedError);
  });
});

describe('Domain error classes', () => {
  it('assigns expected HTTP status and machine code', () => {
    const vErr = new ValidationError('Invalid input', { field: 'email' });
    assert.equal(vErr.statusCode, 400);
    assert.equal(vErr.code, 'VALIDATION_ERROR');
    assert.deepEqual(vErr.details, { field: 'email' });

    const nErr = new NotFoundError('Course missing');
    assert.equal(nErr.statusCode, 404);
    assert.equal(nErr.code, 'NOT_FOUND');
  });
});

describe('Assessment grading logic', () => {
  const sampleQuestions = [
    { id: 10, correct_option_index: 1 },
    { id: 11, correct_option_index: 0 },
    { id: 12, correct_option_index: 2 },
  ];

  it('grades array answers and marks passing score >= 70%', () => {
    const result = gradeQuizSubmission(sampleQuestions, [1, 0, 2]);
    assert.deepEqual(result, {
      correctCount: 3,
      totalQuestions: 3,
      scorePercent: 100,
      passed: true,
    });
  });

  it('grades map answers keyed by question id and detects failure < 70%', () => {
    const result = gradeQuizSubmission(sampleQuestions, { 10: 1, 11: 3, 12: 0 });
    assert.deepEqual(result, {
      correctCount: 1,
      totalQuestions: 3,
      scorePercent: 33,
      passed: false,
    });
  });

  it('throws ValidationError when quiz has no questions', () => {
    assert.throws(() => gradeQuizSubmission([], []), ValidationError);
  });
});
