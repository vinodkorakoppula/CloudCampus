'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  ValidationError,
  UnauthorizedError,
  NotFoundError,
  createLogger,
} = require('../src');

describe('@educloud/common unit tests', () => {
  it('hashes and verifies passwords with unique salts', () => {
    const h1 = hashPassword('EduCloudPass123!');
    const h2 = hashPassword('EduCloudPass123!');
    assert.notEqual(h1, h2);
    assert.equal(verifyPassword('EduCloudPass123!', h1), true);
    assert.equal(verifyPassword('WrongPass', h1), false);
  });

  it('signs and verifies HS256 JWTs and rejects invalid ones', () => {
    const token = signToken({ sub: 7, role: 'student' }, 'test-secret', 60);
    const claims = verifyToken(token, 'test-secret');
    assert.equal(claims.sub, 7);
    assert.equal(claims.role, 'student');
    assert.throws(() => verifyToken(`${token}bad`, 'test-secret'), UnauthorizedError);
  });

  it('constructs structured AppError subclasses', () => {
    const err = new ValidationError('Bad input', { field: 'title' });
    assert.equal(err.statusCode, 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.equal(new NotFoundError('Missing').statusCode, 404);
  });

  it('creates logger with standard methods', () => {
    const logger = createLogger('test-svc');
    assert.equal(typeof logger.info, 'function');
    assert.equal(typeof logger.error, 'function');
  });
});
