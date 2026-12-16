'use strict';

const { ValidationError } = require('../../../packages/common/src/errors');

const PASS_THRESHOLD_PERCENT = 70;

/**
 * Score a quiz submission against ordered quiz questions.
 */
function gradeQuizSubmission(questions, answers) {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new ValidationError('Quiz has no questions');
  }
  let correctCount = 0;
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    const given = Array.isArray(answers)
      ? answers[i]
      : answers && typeof answers === 'object'
        ? answers[String(q.id)]
        : undefined;
    if (Number(given) === Number(q.correct_option_index)) {
      correctCount += 1;
    }
  }
  const totalQuestions = questions.length;
  const scorePercent = Math.round((correctCount / totalQuestions) * 100);
  return {
    correctCount,
    totalQuestions,
    scorePercent,
    passed: scorePercent >= PASS_THRESHOLD_PERCENT,
  };
}

module.exports = { PASS_THRESHOLD_PERCENT, gradeQuizSubmission };
