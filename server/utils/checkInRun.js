const Mentee = require('../models/Mentee');
const Mentor = require('../models/Mentor');
const { CheckInPlan, CheckInForm, CheckInSummary } = require('../models/CheckIn');
const { TOTAL_WEEKS, hashToken, issueForm } = require('./checkIns');
const { veteranEmail, summaryEmail } = require('./checkInEmails');
const { sendEmail } = require('./sendEmail');
const { siteUrl } = require('./siteUrl');
const { logError } = require('./errorLog');

// The daily check-in run (THE-188). Vercel may skip a run, repeat one, or start
// two at once, so:
//   - what is due is worked out from saved dates, and a missed day catches up
//   - each send is claimed in the database first, in one atomic step, so only
//     one run can send it
//   - a send that fails gives its claim back, and the next run tries again
// If the server dies between the claim and the send, that one email is lost.
// The other order would risk sending it twice.

const ROUTE = 'GET /api/cron/check-ins';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Half a day short of a week. The job can start at any minute of its hour, so a
// full seven days would slip to the next day whenever a run started earlier
// than the one the week before.
const WEEK = 7 * DAY - 12 * HOUR;

const later = (a, b) => new Date(Math.max(a ? a.getTime() : 0, b ? b.getTime() : 0));

// The most recent Monday, at midnight UTC.
function lastMonday(now) {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(midnight - ((now.getUTCDay() + 6) % 7) * DAY);
}

async function sendDueCheckIns(now, counts) {
  const plans = await CheckInPlan.find({ active: true });
  for (const plan of plans) {
    if (now - later(plan.startedAt, plan.lastSentAt) < WEEK) continue;

    // Matches only if nothing changed since the plan was read: not another
    // run, not the mentor's switch, and not the veteran opting out.
    const unchanged = { _id: plan._id, active: true, startedAt: plan.startedAt, weeksSent: plan.weeksSent, lastSentAt: plan.lastSentAt };

    try {
      if (plan.weeksSent >= TOTAL_WEEKS) {
        const done = await CheckInPlan.updateOne(unchanged, { $set: { active: false, stoppedAt: now, stoppedBy: 'finished' } });
        counts.finished += done.modifiedCount;
        continue;
      }

      const mentee = await Mentee.findOne({ id: plan.menteeId });
      if (!mentee || !mentee.email) throw new Error('No email address on file, so the check-in was not sent');

      const week = plan.weeksSent + 1;
      const claimed = await CheckInPlan.updateOne(unchanged, { $set: { weeksSent: week, lastSentAt: now } });
      if (claimed.modifiedCount !== 1) continue;

      let token = null;
      try {
        const mentor = await Mentor.findOne({ id: mentee.mentorId, isActive: true });
        token = await issueForm(mentee.id, week, now);
        await sendEmail({
          to: mentee.email,
          replyTo: mentor ? mentor.email : undefined,
          ...veteranEmail({
            mentee,
            week,
            formUrl: `${siteUrl()}/check-in/${token}`,
            documentUrl: `${siteUrl()}/mentee/${mentee.id}`
          })
        });
        counts.sent += 1;
      } catch (err) {
        // Only gives back this run's own claim.
        await CheckInPlan.updateOne(
          { _id: plan._id, weeksSent: week, lastSentAt: now },
          { $set: { weeksSent: plan.weeksSent, lastSentAt: plan.lastSentAt } }
        );
        if (token) await CheckInForm.deleteOne({ tokenHash: hashToken(token) });
        throw err;
      }
    } catch (err) {
      // One veteran's failure must not stop the others.
      counts.failed += 1;
      console.error('Check-in email failed:', err);
      await logError(ROUTE, 'GET', err, plan.menteeId, 'error');
    }
  }
}

async function sendDueSummaries(now, counts) {
  // The claim below relies on the unique index, so wait until it exists.
  await CheckInSummary.init();
  const monday = lastMonday(now);
  const mentors = await Mentor.find({ isActive: true });
  for (const mentor of mentors) {
    try {
      const mentees = await Mentee.find({ mentorId: mentor.id }).sort({ name: 1 });
      const plans = await CheckInPlan.find({ menteeId: { $in: mentees.map((m) => m.id) } });
      if (!plans.length) continue;

      const previous = await CheckInSummary.findOne({ mentorId: mentor.id });
      const lastSentAt = previous ? previous.lastSentAt : null;
      const starts = plans.map((p) => p.startedAt).filter(Boolean);
      const firstStart = starts.length ? new Date(Math.min(...starts)) : now;
      // Due once a Monday has passed since the last summary, or since the first
      // veteran was switched on. A missed Monday goes out the next day.
      if (later(lastSentAt, firstStart) >= monday) continue;

      const since = lastSentAt || new Date(now.getTime() - 7 * DAY);
      const forms = await CheckInForm.find({
        menteeId: { $in: plans.map((p) => p.menteeId) },
        submittedAt: { $gt: since, $lte: now }
      }).sort({ submittedAt: 1 });
      const entries = mentees.map((mentee) => ({
        mentee,
        plan: plans.find((p) => p.menteeId === mentee.id),
        forms: forms.filter((f) => f.menteeId === mentee.id)
      })).filter(({ plan, forms: own }) => plan && (plan.active || own.length || (plan.stoppedAt && plan.stoppedAt > since)));
      if (!entries.length) continue;

      try {
        await CheckInSummary.updateOne({ mentorId: mentor.id, lastSentAt }, { $set: { lastSentAt: now } }, { upsert: true });
      } catch (err) {
        if (err.code === 11000) continue; // Another run claimed it.
        throw err;
      }

      try {
        await sendEmail({ to: mentor.email, ...summaryEmail({ entries, since, dashboardUrl: `${siteUrl()}/mentor` }) });
        counts.summaries += 1;
      } catch (err) {
        await CheckInSummary.updateOne({ mentorId: mentor.id, lastSentAt: now }, { $set: { lastSentAt } });
        throw err;
      }
    } catch (err) {
      counts.failed += 1;
      console.error('Check-in summary failed:', err);
      await logError(ROUTE, 'GET', err, null, 'error');
    }
  }
}

async function runCheckIns(now = new Date()) {
  const counts = { sent: 0, finished: 0, summaries: 0, failed: 0 };
  await sendDueCheckIns(now, counts);
  await sendDueSummaries(now, counts);
  return counts;
}

module.exports = { runCheckIns, lastMonday };
