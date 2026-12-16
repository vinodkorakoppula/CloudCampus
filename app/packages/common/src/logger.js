'use strict';

const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

/**
 * Create a structured JSON logger bound to a service name.
 */
function createLogger(serviceName) {
  const configured = (process.env.LOG_LEVEL || 'info').toLowerCase();
  const threshold = LOG_LEVELS[configured] ?? LOG_LEVELS.info;

  function write(level, message, meta = {}) {
    if ((LOG_LEVELS[level] ?? LOG_LEVELS.info) > threshold) return;
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service: serviceName,
      message,
      ...meta,
    };
    const stream = level === 'error' ? process.stderr : process.stdout;
    stream.write(`${JSON.stringify(entry)}\n`);
  }

  return {
    error: (msg, meta) => write('error', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    debug: (msg, meta) => write('debug', msg, meta),
  };
}

module.exports = { createLogger };
