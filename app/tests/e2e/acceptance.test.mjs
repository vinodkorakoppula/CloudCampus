import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const BASE_URL = (process.env.EDUCLOUD_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');

async function callApi(path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('EduCloud End-to-End Functional Acceptance Test', () => {
  it('executes the complete student journey across all 6 microservices', async () => {
    // 0. Health check across gateway & all 6 services
    const health = await callApi('/api/health/services');
    assert.equal(health.status, 200);
    assert.equal(health.data.gateway, 'ready');

    // 1. Demo student registers
    const uniqueEmail = `student.${Date.now()}@educloud.local`;
    const reg = await callApi('/api/users/register', {
      method: 'POST',
      body: {
        name: 'Acceptance Student',
        email: uniqueEmail,
        password: 'AcceptancePass123!',
        role: 'student',
      },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.data.token);
    const token = reg.data.token;
    const studentId = reg.data.user.id;

    // 2. View course catalogue & pick first seeded course
    const catalogue = await callApi('/api/courses');
    assert.equal(catalogue.status, 200);
    assert.ok(catalogue.data.courses.length >= 1);
    const courseId = catalogue.data.courses[0].id;

    const courseDetail = await callApi(`/api/courses/${courseId}`);
    assert.equal(courseDetail.status, 200);
    assert.ok(courseDetail.data.course.lessons.length >= 1);
    const lessonId = courseDetail.data.course.lessons[0].id;

    // 3. Enroll in the course
    const enroll = await callApi('/api/enrollments', {
      method: 'POST',
      token,
      body: { courseId },
    });
    assert.equal(enroll.status, 201);
    assert.equal(enroll.data.enrollment.course_id, courseId);

    // 4. Complete a lesson -> Progress Service records completion
    const progress = await callApi('/api/progress/complete', {
      method: 'POST',
      token,
      body: { courseId, lessonId },
    });
    assert.equal(progress.status, 201);
    assert.equal(progress.data.progress.completedCount, 1);

    // 5. Load quiz & submit answers -> Assessment Service records result
    const quizList = await callApi(`/api/assessments/courses/${courseId}`);
    assert.equal(quizList.status, 200);
    assert.ok(quizList.data.quizzes.length >= 1);
    const quiz = quizList.data.quizzes[0];
    const answers = quiz.questions.map(() => 0);

    const quizSubmit = await callApi(`/api/assessments/${quiz.id}/submit`, {
      method: 'POST',
      token,
      body: { answers },
    });
    assert.equal(quizSubmit.status, 201);
    assert.equal(quizSubmit.data.result.student_id, studentId);

    // 6. Verify Notification Service recorded enrollment, progress, and assessment notifications
    const notifs = await callApi('/api/notifications', { token });
    assert.equal(notifs.status, 200);
    const types = new Set(notifs.data.notifications.map((n) => n.type));
    assert.ok(types.has('ENROLLMENT'));
    assert.ok(types.has('PROGRESS'));
    assert.ok(types.has('ASSESSMENT'));
  });
});
