const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { CheckInPlan, CheckInForm } = require('../models/CheckIn');
const { MAX_ANSWER_LENGTH, questionsForWeek, hashToken } = require('../utils/checkIns');
const { logError } = require('../utils/errorLog');

// The veteran's side of the weekly check-in (THE-188). There is no login here:
// the random token in the link is the permission. It allows two things only,
// answering that week's questions and stopping the emails. Nothing here
// returns a name, a profile field, or earlier answers.
//
// Opening a link never changes anything, because mail scanners open links.

// Why a form can't be answered, or null if it can.
function formProblem(form, now) {
  if (!form) return { status: 404, error: 'not_found' };
  if (form.submittedAt) return { status: 410, error: 'already_answered', week: form.week };
  if (form.expiresAt <= now) return { status: 410, error: 'expired' };
  return null;
}

// ── GET /api/check-in/:token ─────────────────────────────────────────────────

router.get('/:token', async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    res.set('Cache-Control', 'private, no-store');
    const form = await CheckInForm.findOne({ tokenHash: hashToken(req.params.token) });
    const problem = formProblem(form, new Date());
    if (problem) return res.status(problem.status).json({ error: problem.error, week: problem.week });
    res.json({ week: form.week, questions: questionsForWeek(form.week), maxLength: MAX_ANSWER_LENGTH });
  } catch (err) {
    console.error('Error reading check-in form:', err);
    await logError('GET /api/check-in/:token', 'GET', err, null);
    res.status(500).json({ error: 'Failed to load the form' });
  }
});

// ── POST /api/check-in/:token ────────────────────────────────────────────────

router.post('/:token', async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const tokenHash = hashToken(req.params.token);
    const now = new Date();
    const form = await CheckInForm.findOne({ tokenHash });
    const problem = formProblem(form, now);
    if (problem) return res.status(problem.status).json({ error: problem.error, week: problem.week });

    const questions = questionsForWeek(form.week);
    const { answers } = req.body;
    const wellFormed = Array.isArray(answers)
      && answers.length === questions.length
      && answers.every((a) => typeof a === 'string' && a.length <= MAX_ANSWER_LENGTH);
    if (!wellFormed) return res.status(400).json({ error: 'invalid_answers' });
    if (!answers.some((a) => a.trim())) return res.status(400).json({ error: 'empty' });

    // The conditions are repeated in the write, so two submits at the same
    // moment can't both be saved.
    const saved = await CheckInForm.findOneAndUpdate(
      { tokenHash, submittedAt: null, expiresAt: { $gt: now } },
      { $set: { submittedAt: now, answers: questions.map((question, i) => ({ question, answer: answers[i].trim() })) } }
    );
    if (!saved) return res.status(410).json({ error: 'already_answered', week: form.week });
    res.json({ success: true });
  } catch (err) {
    console.error('Error saving check-in answers:', err);
    await logError('POST /api/check-in/:token', 'POST', err, null, 'critical');
    res.status(500).json({ error: 'Failed to save your answers' });
  }
});

// ── POST /api/check-in/:token/stop ───────────────────────────────────────────

// Works for an answered or expired form too: someone who wants the emails to
// stop should be able to use any of them.
router.post('/:token/stop', async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const form = await CheckInForm.findOne({ tokenHash: hashToken(req.params.token) });
    if (!form) return res.status(404).json({ error: 'not_found' });
    await CheckInPlan.updateOne(
      { menteeId: form.menteeId },
      { $set: { active: false, stoppedAt: new Date(), stoppedBy: 'veteran' } },
      { upsert: true }
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Error stopping check-ins:', err);
    await logError('POST /api/check-in/:token/stop', 'POST', err, null, 'critical');
    res.status(500).json({ error: 'Failed to stop the emails' });
  }
});

module.exports = router;
