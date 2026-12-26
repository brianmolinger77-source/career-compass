const ErrorLog = require('../models/ErrorLog');
const Mentor = require('../models/Mentor');
const AlertState = require('../models/AlertState');
const { sendEmail } = require('./sendEmail');
const { siteUrl } = require('./siteUrl');

const COOLDOWN = 60 * 60 * 1000;

function alertEmail({ route, now, groups, since }) {
  const total = groups.reduce((sum, g) => sum + g.count, 0);
  const region = process.env.VERCEL_ENV === 'preview' ? '[Test region] ' : '';
  const time = (date) => `${date.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' })} Eastern`;
  return {
    subject: `${region}Career Compass: ${total} ${total === 1 ? 'error' : 'errors'}`,
    text: [
      ...(route
        ? ['Something in Career Compass just failed.', '', `What: ${route}`, `When: ${time(now)}`]
        : ['These errors happened within an hour of the last alert, so they were held until now.']),
      '',
      since ? `Errors since the last alert (${time(since)}):` : 'Errors so far:',
      ...groups.map((g) => `- ${g._id}: ${g.count}`),
      '',
      'The details are in the error log. Sign in to the mentor dashboard first, then open:',
      `${siteUrl()}/api/mentor/errors`,
      '',
      'You get at most one of these an hour. Errors in the next hour are saved, and you hear about them in the next alert or after the next daily job.'
    ].join('\n')
  };
}

// Emails the active superusers about an error that was just saved, at most once
// an hour. The email leaves out the error message and the veteran's ID, because
// either could say something about a veteran.
//
// One atomic step claims the hour, so errors at the same moment send one email.
// If the email is refused, the claim is given back and the next error tries again.
async function alertOnError(route, now) {
  // Vercel sets VERCEL_ENV. Without it this is someone's own computer.
  if (!process.env.VERCEL_ENV) return;
  try {
    let previous;
    try {
      previous = await AlertState.findOneAndUpdate(
        { _id: 'errors', $or: [{ lastSentAt: null }, { lastSentAt: { $lte: new Date(now.getTime() - COOLDOWN) } }] },
        { $set: { lastSentAt: now } },
        { upsert: true, returnDocument: 'before' }
      ).lean();
    } catch (err) {
      if (err.code === 11000) return; // Another alert has this hour.
      throw err;
    }
    const since = previous ? previous.lastSentAt : null;

    try {
      const groups = await ErrorLog.aggregate([
        { $match: { severity: { $ne: 'notice' }, ...(since ? { createdAt: { $gt: since } } : {}) } },
        { $group: { _id: '$route', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } }
      ]);
      const to = (await Mentor.find({ role: 'superuser', isActive: true })).map((m) => m.email);
      if (!to.length) throw new Error('No active superuser to alert');
      await sendEmail({ to, ...alertEmail({ route, now, groups, since }) });
    } catch (err) {
      await AlertState.updateOne({ _id: 'errors', lastSentAt: now }, { $set: { lastSentAt: since } });
      throw err;
    }
  } catch (err) {
    console.error('Alert email failed:', err);
  }
}

// Called by the daily job. An error in the quiet hour after an alert is only
// emailed with the next error, which might never come, so this sends what is left.
async function alertHeldBack() {
  try {
    const state = await AlertState.findById('errors').lean();
    const since = state && state.lastSentAt;
    const held = await ErrorLog.exists({ severity: { $ne: 'notice' }, ...(since ? { createdAt: { $gt: since } } : {}) });
    if (held) await alertOnError(null, new Date());
  } catch (err) {
    console.error('Held-back alert failed:', err);
  }
}

module.exports = { alertOnError, alertHeldBack };
