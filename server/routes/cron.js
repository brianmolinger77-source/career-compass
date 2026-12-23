const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const mongoose = require('mongoose');
const { runCheckIns } = require('../utils/checkInRun');
const { logError } = require('../utils/errorLog');

const DAY = 24 * 60 * 60 * 1000;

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
    // In the test region only, ?daysAhead=7 runs the job as if it were a week
    // from now, so six weeks can be rehearsed in a few minutes.
    let now = new Date();
    const daysAhead = Number(req.query.daysAhead);
    if (process.env.VERCEL_ENV === 'preview' && daysAhead > 0 && daysAhead <= 60) {
      now = new Date(now.getTime() + daysAhead * DAY);
    }
    const counts = await runCheckIns(now);
    // Counts only. A quiet day logs a line too, so a missing line means the run
    // never got this far.
    console.log(`Check-in run finished: ${JSON.stringify(counts)}`);
    // A failed status makes the run stand out in Vercel's logs. The emails that
    // did go out stay sent, and the rest are tried again on the next run.
    res.status(counts.failed ? 500 : 200).json(counts);
  } catch (err) {
    console.error('Check-in run failed:', err);
    await logError('GET /api/cron/check-ins', 'GET', err, null, 'critical');
    res.status(500).json({ error: 'The check-in run failed' });
  }
});

module.exports = router;
