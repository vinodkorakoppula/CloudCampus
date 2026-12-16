import React, { useEffect, useState } from 'react';
import { apiRequest } from './api';

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem('educloud_token') || '');
  const [user, setUser] = useState(null);
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '', role: 'student' });

  const [courses, setCourses] = useState([]);
  const [selectedCourse, setSelectedCourse] = useState(null);
  const [enrollments, setEnrollments] = useState([]);
  const [progressByCourse, setProgressByCourse] = useState({});
  const [quizzes, setQuizzes] = useState([]);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [quizResults, setQuizResults] = useState([]);
  const [notifications, setNotifications] = useState([]);

  const [newCourse, setNewCourse] = useState({
    code: '',
    title: '',
    description: '',
    instructor: '',
    level: 'Beginner',
  });

  const [activeTab, setActiveTab] = useState('catalogue');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    loadCourses();
  }, []);

  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    localStorage.setItem('educloud_token', token);
    loadStudentDashboard(token);
  }, [token]);

  async function loadCourses() {
    try {
      const data = await apiRequest('/api/courses');
      setCourses(data.courses || []);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function loadStudentDashboard(authToken) {
    try {
      const me = await apiRequest('/api/users/me', { token: authToken });
      setUser(me.user);

      const [enr, prog, res, notif] = await Promise.all([
        apiRequest('/api/enrollments', { token: authToken }),
        apiRequest('/api/progress', { token: authToken }),
        apiRequest('/api/assessments/results', { token: authToken }),
        apiRequest('/api/notifications', { token: authToken }),
      ]);

      setEnrollments(enr.enrollments || []);
      const progMap = {};
      for (const c of prog.courses || []) {
        progMap[c.courseId] = c;
      }
      setProgressByCourse(progMap);
      setQuizResults(res.results || []);
      setNotifications(notif.notifications || []);
    } catch (err) {
      setErrorMessage(err.message);
      if (err.message.toLowerCase().includes('token')) {
        handleLogout();
      }
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    setErrorMessage('');
    setStatusMessage('');
    try {
      const endpoint = authMode === 'register' ? '/api/users/register' : '/api/users/login';
      const body = authMode === 'register'
        ? authForm
        : { email: authForm.email, password: authForm.password };
      const data = await apiRequest(endpoint, { method: 'POST', body });
      setToken(data.token);
      setStatusMessage(`Signed in as ${data.user.name} (${data.user.role}).`);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  function handleLogout() {
    localStorage.removeItem('educloud_token');
    setToken('');
    setUser(null);
    setEnrollments([]);
    setProgressByCourse({});
    setQuizResults([]);
    setNotifications([]);
  }

  async function openCourseDetail(courseId) {
    setErrorMessage('');
    try {
      const [courseData, quizData] = await Promise.all([
        apiRequest(`/api/courses/${courseId}`),
        apiRequest(`/api/assessments/courses/${courseId}`),
      ]);
      setSelectedCourse(courseData.course);
      setQuizzes(quizData.quizzes || []);
      setQuizAnswers({});
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleEnroll(courseId) {
    setErrorMessage('');
    setStatusMessage('');
    try {
      await apiRequest('/api/enrollments', {
        method: 'POST',
        token,
        body: { courseId },
      });
      setStatusMessage('Enrolled in course!');
      await loadStudentDashboard(token);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleCompleteLesson(courseId, lessonId) {
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await apiRequest('/api/progress/complete', {
        method: 'POST',
        token,
        body: { courseId, lessonId },
      });
      setStatusMessage(`Lesson recorded (${res.progress.percentage}% complete).`);
      await loadStudentDashboard(token);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleSubmitQuiz(quiz) {
    setErrorMessage('');
    setStatusMessage('');
    try {
      const answersForQuiz = quizAnswers[quiz.id] || {};
      const res = await apiRequest(`/api/assessments/${quiz.id}/submit`, {
        method: 'POST',
        token,
        body: { answers: answersForQuiz },
      });
      setStatusMessage(
        `Quiz graded: ${res.result.score_percent}% (${res.result.passed ? 'Passed' : 'Try again'})`
      );
      await loadStudentDashboard(token);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleCreateCourse(e) {
    e.preventDefault();
    setErrorMessage('');
    setStatusMessage('');
    try {
      await apiRequest('/api/courses', {
        method: 'POST',
        token,
        body: newCourse,
      });
      setNewCourse({ code: '', title: '', description: '', instructor: '', level: 'Beginner' });
      setStatusMessage('Course created.');
      await loadCourses();
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function markNotificationRead(id) {
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'PATCH', token });
      await loadStudentDashboard(token);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  const enrolledIds = new Set(enrollments.map((e) => e.course_id));
  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <div className="container">
      <header className="topbar">
        <div>
          <h1>EduCloud</h1>
          <p className="subtitle">Cloud-Native Learning Management Platform</p>
        </div>
        {user && (
          <div className="user-bar">
            <span>{user.name} ({user.role})</span>
            <button className="btn btn-secondary" onClick={handleLogout}>Sign Out</button>
          </div>
        )}
      </header>

      {errorMessage && <div className="banner banner-error">{errorMessage}</div>}
      {statusMessage && <div className="banner banner-ok">{statusMessage}</div>}

      {!user ? (
        <section className="card auth-card">
          <div className="tabs">
            <button
              className={authMode === 'login' ? 'tab active' : 'tab'}
              onClick={() => setAuthMode('login')}
            >
              Sign In
            </button>
            <button
              className={authMode === 'register' ? 'tab active' : 'tab'}
              onClick={() => setAuthMode('register')}
            >
              Register
            </button>
          </div>
          <form onSubmit={handleAuthSubmit} className="stack">
            {authMode === 'register' && (
              <>
                <input
                  placeholder="Full Name"
                  value={authForm.name}
                  onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                  required
                />
                <select
                  value={authForm.role}
                  onChange={(e) => setAuthForm({ ...authForm, role: e.target.value })}
                >
                  <option value="student">Student</option>
                  <option value="admin">Administrator</option>
                </select>
              </>
            )}
            <input
              type="email"
              placeholder="Email"
              value={authForm.email}
              onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
              required
            />
            <input
              type="password"
              placeholder="Password (min 8 chars)"
              value={authForm.password}
              onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
              required
            />
            <button className="btn" type="submit">
              {authMode === 'register' ? 'Create Account' : 'Sign In'}
            </button>
          </form>
        </section>
      ) : (
        <>
          <nav className="tabs">
            <button className={activeTab === 'catalogue' ? 'tab active' : 'tab'} onClick={() => setActiveTab('catalogue')}>
              Courses ({courses.length})
            </button>
            <button className={activeTab === 'enrollments' ? 'tab active' : 'tab'} onClick={() => setActiveTab('enrollments')}>
              My Learning ({enrollments.length})
            </button>
            <button className={activeTab === 'assessments' ? 'tab active' : 'tab'} onClick={() => setActiveTab('assessments')}>
              Quiz Results ({quizResults.length})
            </button>
            <button className={activeTab === 'notifications' ? 'tab active' : 'tab'} onClick={() => setActiveTab('notifications')}>
              Notifications ({unreadCount} unread)
            </button>
            {user.role === 'admin' && (
              <button className={activeTab === 'admin' ? 'tab active' : 'tab'} onClick={() => setActiveTab('admin')}>
                Admin
              </button>
            )}
          </nav>

          {activeTab === 'catalogue' && (
            <div className="grid">
              <div className="card">
                <h2>Course Catalogue</h2>
                {courses.map((course) => (
                  <div key={course.id} className="list-item">
                    <div>
                      <strong>{course.code}</strong> — {course.title}
                      <p className="muted">{course.description}</p>
                      <small>{course.instructor} · {course.level} · {course.lesson_count} lessons</small>
                    </div>
                    <div className="actions">
                      <button className="btn btn-secondary" onClick={() => openCourseDetail(course.id)}>
                        Details
                      </button>
                      {!enrolledIds.has(course.id) ? (
                        <button className="btn" onClick={() => handleEnroll(course.id)}>Enroll</button>
                      ) : (
                        <span className="badge">Enrolled</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {selectedCourse && (
                <div className="card">
                  <h2>{selectedCourse.title}</h2>
                  <p>{selectedCourse.description}</p>
                  <h3>Lessons</h3>
                  {(selectedCourse.lessons || []).map((lesson) => {
                    const completedIds = progressByCourse[selectedCourse.id]?.completedLessonIds || [];
                    const isDone = completedIds.includes(lesson.id);
                    return (
                      <div key={lesson.id} className="list-item">
                        <div>
                          <strong>{lesson.position}. {lesson.title}</strong>
                          <p className="muted">{lesson.summary}</p>
                        </div>
                        {enrolledIds.has(selectedCourse.id) && (
                          <button
                            className={isDone ? 'btn btn-secondary' : 'btn'}
                            disabled={isDone}
                            onClick={() => handleCompleteLesson(selectedCourse.id, lesson.id)}
                          >
                            {isDone ? 'Completed' : 'Mark Complete'}
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <h3>Quizzes</h3>
                  {quizzes.length === 0 && <p className="muted">No quizzes yet for this course.</p>}
                  {quizzes.map((quiz) => (
                    <div key={quiz.id} className="quiz-box">
                      <h4>{quiz.title}</h4>
                      {(quiz.questions || []).map((q) => (
                        <div key={q.id} className="question">
                          <p>{q.position}. {q.prompt}</p>
                          {(q.options || []).map((opt, idx) => (
                            <label key={idx} className="option">
                              <input
                                type="radio"
                                name={`q-${quiz.id}-${q.id}`}
                                checked={(quizAnswers[quiz.id]?.[q.id] ?? -1) === idx}
                                onChange={() =>
                                  setQuizAnswers({
                                    ...quizAnswers,
                                    [quiz.id]: { ...(quizAnswers[quiz.id] || {}), [q.id]: idx },
                                  })
                                }
                              />
                              {opt}
                            </label>
                          ))}
                        </div>
                      ))}
                      <button className="btn" onClick={() => handleSubmitQuiz(quiz)}>
                        Submit Quiz
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'enrollments' && (
            <section className="card">
              <h2>My Enrollments & Progress</h2>
              {enrollments.length === 0 && <p className="muted">Enroll in a course from the catalogue to start learning.</p>}
              {enrollments.map((enr) => {
                const prog = progressByCourse[enr.course_id];
                const course = courses.find((c) => c.id === enr.course_id);
                const total = course?.lesson_count || 1;
                const done = prog?.completedCount || 0;
                const pct = Math.round((done / total) * 100);
                return (
                  <div key={enr.id} className="list-item">
                    <div>
                      <strong>{enr.course_title}</strong>
                      <p className="muted">Progress: {done}/{total} lessons ({pct}%)</p>
                    </div>
                    <button
                      className="btn"
                      onClick={() => {
                        openCourseDetail(enr.course_id);
                        setActiveTab('catalogue');
                      }}
                    >
                      Continue
                    </button>
                  </div>
                );
              })}
            </section>
          )}

          {activeTab === 'assessments' && (
            <section className="card">
              <h2>Assessment Results</h2>
              {quizResults.length === 0 && <p className="muted">No quiz attempts yet.</p>}
              {quizResults.map((r) => (
                <div key={r.id} className="list-item">
                  <div>
                    <strong>{r.quiz_title}</strong>
                    <p className="muted">{r.correct_count}/{r.total_questions} correct</p>
                  </div>
                  <span className={r.passed ? 'badge' : 'badge badge-warn'}>
                    {r.score_percent}% — {r.passed ? 'PASSED' : 'FAILED'}
                  </span>
                </div>
              ))}
            </section>
          )}

          {activeTab === 'notifications' && (
            <section className="card">
              <h2>In-App Notifications</h2>
              {notifications.length === 0 && <p className="muted">No notifications yet.</p>}
              {notifications.map((n) => (
                <div key={n.id} className="list-item">
                  <div>
                    <strong>[{n.type}] {n.title}</strong>
                    <p className="muted">{n.message}</p>
                  </div>
                  {!n.is_read ? (
                    <button className="btn btn-secondary" onClick={() => markNotificationRead(n.id)}>
                      Mark Read
                    </button>
                  ) : (
                    <span className="muted">Read</span>
                  )}
                </div>
              ))}
            </section>
          )}

          {activeTab === 'admin' && user.role === 'admin' && (
            <section className="card">
              <h2>Create Course (Admin)</h2>
              <form onSubmit={handleCreateCourse} className="stack">
                <input
                  placeholder="Course Code (e.g. EKS-401)"
                  value={newCourse.code}
                  onChange={(e) => setNewCourse({ ...newCourse, code: e.target.value })}
                  required
                />
                <input
                  placeholder="Title"
                  value={newCourse.title}
                  onChange={(e) => setNewCourse({ ...newCourse, title: e.target.value })}
                  required
                />
                <input
                  placeholder="Instructor"
                  value={newCourse.instructor}
                  onChange={(e) => setNewCourse({ ...newCourse, instructor: e.target.value })}
                  required
                />
                <textarea
                  placeholder="Description"
                  value={newCourse.description}
                  onChange={(e) => setNewCourse({ ...newCourse, description: e.target.value })}
                  required
                />
                <button className="btn" type="submit">Create Course</button>
              </form>
            </section>
          )}
        </>
      )}
    </div>
  );
}
