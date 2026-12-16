'use strict';

const { AppError } = require('./errors');

/**
 * Perform an HTTP JSON call to a downstream service with timeout & correlation header.
 */
async function requestJson(url, options = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    requestId,
    timeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 5000),
  } = options;

  const finalHeaders = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(requestId ? { 'x-request-id': requestId } : {}),
    ...headers,
  };

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: finalHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new AppError(504, 'UPSTREAM_TIMEOUT', `Upstream request timed out: ${url}`);
    }
    throw new AppError(502, 'UPSTREAM_UNAVAILABLE', `Upstream service unavailable: ${err.message}`);
  }

  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }

  if (!response.ok) {
    const errObj = parsed && parsed.error ? parsed.error : {};
    throw new AppError(
      response.status,
      errObj.code || 'UPSTREAM_ERROR',
      errObj.message || `Upstream returned HTTP ${response.status}`,
      errObj.details
    );
  }

  return parsed;
}

module.exports = { requestJson };
