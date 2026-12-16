'use strict';

const { requestJson } = require('./httpClient');

/**
 * Best-effort simulated in-app notification dispatch to Notification Service.
 */
async function notifyUser({ userId, type, title, message, requestId, logger }) {
  const baseUrl = (process.env.NOTIFICATION_SERVICE_URL || 'http://notification-service:3006').replace(/\/+$/, '');
  try {
    await requestJson(`${baseUrl}/api/notifications`, {
      method: 'POST',
      body: { userId, type, title, message },
      requestId,
      timeoutMs: 2500,
    });
  } catch (err) {
    if (logger) {
      logger.warn('notification_emit_failed', { requestId, userId, type, error: err.message });
    }
  }
}

module.exports = { notifyUser };
