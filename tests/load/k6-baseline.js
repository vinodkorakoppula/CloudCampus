import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

// Repeatable steady-traffic availability test for EduCloud (Stage 3 baseline & Stage 4 upgrade).
// Usage:
//   k6 run -e BASE_URL=http://<ALB_DNS> tests/load/k6-baseline.js
//   k6 run -e BASE_URL=http://<ALB_DNS> -e DURATION=10m -e VUS=10 tests/load/k6-baseline.js

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const VUS = Number(__ENV.VUS || 5);
const DURATION = __ENV.DURATION || '2m';

export const failedRequests = new Counter('educloud_failed_requests');
export const errorRate = new Rate('educloud_error_rate');

export const options = {
  vus: VUS,
  duration: DURATION,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

export default function () {
  const endpoints = [
    { name: 'frontend_root', url: `${BASE_URL}/` },
    { name: 'gateway_health', url: `${BASE_URL}/api/health/services` },
    { name: 'courses_list', url: `${BASE_URL}/api/courses` },
    { name: 'course_detail', url: `${BASE_URL}/api/courses/1` },
    { name: 'course_quiz', url: `${BASE_URL}/api/assessments/courses/1` },
  ];

  for (const ep of endpoints) {
    const res = http.get(ep.url, {
      tags: { endpoint: ep.name },
      timeout: '5s',
    });

    const ok = check(res, {
      'status is 200': (r) => r.status === 200,
    });

    errorRate.add(!ok);
    if (!ok) {
      failedRequests.add(1);
    }
  }

  sleep(0.5);
}

export function handleSummary(data) {
  const totalReqs = data.metrics.http_reqs?.values?.count || 0;
  const failedRate = data.metrics.http_req_failed?.values?.rate || 0;
  const failedCount = Math.round(totalReqs * failedRate);
  const successCount = totalReqs - failedCount;
  const dur = data.metrics.http_req_duration?.values || {};

  const summary = {
    baseUrl: BASE_URL,
    duration: DURATION,
    vus: VUS,
    totalRequests: totalReqs,
    successfulRequests: successCount,
    failedRequests: failedCount,
    errorRatePercent: Number((failedRate * 100).toFixed(4)),
    latencyMs: {
      avg: Number((dur.avg || 0).toFixed(2)),
      p50: Number((dur.med || 0).toFixed(2)),
      p90: Number((dur['p(90)'] || 0).toFixed(2)),
      p95: Number((dur['p(95)'] || 0).toFixed(2)),
      max: Number((dur.max || 0).toFixed(2)),
    },
  };

  return {
    stdout: `\n=== EduCloud Availability Summary ===\n${JSON.stringify(summary, null, 2)}\n`,
    'k6-summary.json': JSON.stringify(summary, null, 2),
  };
}
