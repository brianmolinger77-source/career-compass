const crypto = require('crypto');
const { CheckInForm } = require('../models/CheckIn');

const TOTAL_WEEKS = 6;
const FORM_DAYS = 14;
const MAX_ANSWER_LENGTH = 2000;

const WEEKLY_QUESTIONS = [
  'What did you get done?',
  'Where did you get stuck?',
  'Did anything sound wrong, or not like you?'
];

const CLOSING_QUESTIONS = [
  'Think of a job you want. Why would you be a good fit for it, and why is it a good fit for you?',
  'What would you change about Career Compass?',
  'Do you know another veteran this could help? A yes or no is fine.'
];

function questionsForWeek(week) {
  return week >= TOTAL_WEEKS ? CLOSING_QUESTIONS : WEEKLY_QUESTIONS;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Creates a form and returns the raw token for its link. The raw token is not
// stored anywhere, so this is the only chance to use it.
async function issueForm(menteeId, week, now = new Date()) {
  const token = crypto.randomBytes(32).toString('hex');
  await CheckInForm.create({
    menteeId,
    week,
    tokenHash: hashToken(token),
    createdAt: now,
    expiresAt: new Date(now.getTime() + FORM_DAYS * 24 * 60 * 60 * 1000)
  });
  return token;
}

module.exports = { TOTAL_WEEKS, FORM_DAYS, MAX_ANSWER_LENGTH, questionsForWeek, hashToken, issueForm };
