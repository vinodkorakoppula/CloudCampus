'use strict';

const crypto = require('crypto');
const { UnauthorizedError, ForbiddenError } = require('./errors');

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input) {
  return Buffer.from(input, 'base64url').toString('utf8');
}

/**
 * Hash a plaintext password with a random 16-byte salt using Node's native scrypt.
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored salt:hash string in constant time.
 */
function verifyPassword(password, storedHash) {
  const [salt, originalHex] = String(storedHash || '').split(':');
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

/**
 * Sign a compact HS256 JWT without native dependencies.
 */
function signToken(payload, secret, ttlSeconds = 3600 * 8) {
  if (!secret) throw new Error('JWT_SECRET must be configured');
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds }));
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

/**
 * Verify and decode an HS256 JWT.
 */
function verifyToken(token, secret) {
  if (!secret) throw new Error('JWT_SECRET must be configured');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new UnauthorizedError('Malformed token');

  const [header, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest();
  const actualSig = Buffer.from(sig, 'base64url');

  if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
    throw new UnauthorizedError('Invalid token signature');
  }

  const claims = JSON.parse(base64UrlDecode(body));
  if (claims.exp && Math.floor(Date.now() / 1000) >= claims.exp) {
    throw new UnauthorizedError('Token expired');
  }
  return claims;
}

/**
 * Express middleware enforcing Bearer JWT authentication.
 */
function requireAuth(getSecret = () => process.env.JWT_SECRET) {
  return (req, res, next) => {
    const authHeader = req.header('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return next(new UnauthorizedError('Missing Bearer token'));
    try {
      req.user = verifyToken(match[1], getSecret());
      return next();
    } catch (err) {
      return next(err instanceof UnauthorizedError ? err : new UnauthorizedError('Invalid token'));
    }
  };
}

/**
 * Express middleware enforcing one of the allowed user roles.
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new ForbiddenError('Insufficient permissions'));
    }
    return next();
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  requireAuth,
  requireRole,
};
