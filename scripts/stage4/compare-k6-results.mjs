#!/usr/bin/env node

/**
 * Compare k6 JSON summaries captured before, during, and after the Stage 4 EKS upgrade.
 * Never claims zero downtime if any failed request was recorded.
 *
 * Usage:
 *   node scripts/stage4/compare-k6-results.mjs <before.json> <during.json> <after.json>
 */

import fs from 'node:fs';

const files = process.argv.slice(2);
if (files.length < 2) {
  console.error('Usage: node compare-k6-results.mjs <before.json> <during.json> [after.json]');
  process.exit(1);
}

const labels = ['Before Upgrade', 'During Upgrade', 'After Upgrade'];
const rows = files.map((file, idx) => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    phase: labels[idx] || file,
    totalRequests: data.totalRequests ?? 0,
    successfulRequests: data.successfulRequests ?? 0,
    failedRequests: data.failedRequests ?? 0,
    errorRatePercent: data.errorRatePercent ?? 0,
    p50Ms: data.latencyMs?.p50 ?? 0,
    p95Ms: data.latencyMs?.p95 ?? 0,
    maxMs: data.latencyMs?.max ?? 0,
  };
});

console.table(rows);

const totalFailed = rows.reduce((sum, r) => sum + Number(r.failedRequests || 0), 0);
if (totalFailed === 0) {
  console.log('MEASURED RESULT: 0 failed requests across all recorded phases (zero-downtime objective met).');
} else {
  console.log(`MEASURED RESULT: ${totalFailed} failed request(s) recorded — DO NOT claim zero downtime; investigate causes in cluster events/logs.`);
  process.exitCode = 2;
}
