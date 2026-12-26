const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const mongoose = require('mongoose');
const Mentor = require('../models/Mentor');
const { runCheckIns } = require('../utils/checkInRun');
const { rehearseWeek } = require('../utils/checkInRehearsal');
const { logError } = require('../utils/errorLog');
const { alertHeldBack } = require('../utils/alert');
const JobRun = require('../models/JobRun');

// Vercel sends CRON_SECRET as a bearer token. With no secret set, every
// request is refused.
function requireCronSecret(req, res, next) {
  const secret = process.env.CRON_SECRET;
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  const sent = req.get('authorization') || '';
  if (secret && crypto.timingSafeEqual(digest(sent), digest(`Bearer ${secret}`))) return next();
  console.warn(`Check-in run refused: ${secret ? 'the secret did not match' : 'CRON_SECRET is not set'}`);
  res.status(401).json({ error: 'Unauthorized' });
}

// ── GET /api/cron/check-ins ──────────────────────────────────────────────────

// Called once a day by the schedule in vercel.json. A GET because that is what
// Vercel sends. The reply holds counts only.
router.get('/check-ins', requireCronSecret, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    res.set('Cache-Control', 'private, no-store');
    const counts = await runCheckIns();
    // Counts only. A quiet day logs a line too, so a missing line means the run
    // never got this far.
    console.log(`Check-in run finished: ${JSON.stringify(counts)}`);
    // Read by /api/health/check-ins, so a day with no run gets noticed.
    await JobRun.updateOne({ _id: 'check-ins' }, { $set: { finishedAt: new Date() } }, { upsert: true });
    await alertHeldBack();
    // A failed status makes the run stand out in Vercel's logs. The emails that
    // did go out stay sent, and the rest are tried again on the next run.
    res.status(counts.failed ? 500 : 200).json(counts);
  } catch (err) {
    console.error('Check-in run failed:', err);
    await logError('GET /api/cron/check-ins', 'GET', err, null, 'critical');
    res.status(500).json({ error: 'The check-in run failed' });
  }
});

// ── POST /api/cron/check-ins/rehearse ────────────────────────────────────────

// Test region only: plays one week of check-ins for a made-up veteran. It needs
// a superuser's login instead of the secret. Everywhere else it doesn't exist.
router.post('/check-ins/rehearse', async (req, res) => {
  if (process.env.VERCEL_ENV !== 'preview' || !req.session || req.session.role !== 'superuser') {
    return res.status(404).json({ error: 'Not found' });
  }
  try {
    await mongoose.connection.asPromise();
    const superuser = await Mentor.findOne({ id: req.session.mentorId });
    const counts = await rehearseWeek(superuser, req.body.restart === true);
    res.status(counts.failed ? 500 : 200).json(counts);
  } catch (err) {
    console.error('Check-in rehearsal failed:', err);
    await logError('POST /api/cron/check-ins/rehearse', 'POST', err, null);
    res.status(500).json({ error: 'The rehearsal failed' });
  }
});

module.exports = router;
