const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { connectDb } = require('../db');
const JobRun = require('../models/JobRun');

// Two addresses an outside monitor watches (THE-181). Anyone can open them, so
// they answer only "ok" or "not ok": no counts, names or error detail. A monitor
// emails Brian when one stops answering 200.

// The monitor needs an answer during an outage, not a long wait.
const TIME_LIMIT_MS = 8000;
// The job runs once a day, at any minute of its hour, so 25 hours is normal.
const JOB_LIMIT_MS = 26 * 60 * 60 * 1000;

async function withinLimit(work) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('No answer from the database in time')), TIME_LIMIT_MS);
  });
  try {
    return await Promise.race([work(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

// Runs one check. A check returns null when all is well, or a plain message.
const answer = (check) => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  let problem;
  try {
    problem = await withinLimit(async () => {
      await connectDb();
      return check();
    });
  } catch (err) {
    console.error('Health check failed:', err.message);
    problem = 'The app can\'t reach its database right now.';
  }
  if (problem) return res.status(503).json({ ok: false, error: problem });
  res.json({ ok: true });
};

// ── GET /api/health: the site is up and its database answers ─────────────────
router.get('/', answer(async () => {
  await mongoose.connection.db.command({ ping: 1 });
  return null;
}));

// ── GET /api/health/check-ins: the daily job finished lately ─────────────────
router.get('/check-ins', answer(async () => {
  const run = await JobRun.findById('check-ins').lean();
  if (run && Date.now() - run.finishedAt.getTime() <= JOB_LIMIT_MS) return null;
  return 'The daily check-in job has not finished in the last 26 hours.';
}));

module.exports = router;
