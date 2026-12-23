const ErrorLog = require('../models/ErrorLog');
const { alertOnError } = require('./alert');

// Saves one row and, unless it is only a notice, emails the superuser
// (utils/alert.js, at most one email an hour). Never throws.
//
// severity: 'critical', 'error', or 'notice' for something worth keeping that
// isn't a fault, such as a lockout.
async function logError(route, method, err, menteeId, severity) {
  const createdAt = new Date();
  try {
    await ErrorLog.create({
      route,
      method,
      errorMessage: err.message || String(err),
      stackExcerpt: err.stack ? err.stack.split('\n').slice(0, 5).join('\n') : '',
      menteeId: menteeId || '',
      severity: severity || 'error',
      createdAt
    });
  } catch (logErr) {
    // The database is most likely down, and the alert needs it too. Stop here
    // rather than make the visitor wait for a second timeout.
    console.error('Error log write failed:', logErr);
    return;
  }
  if (severity !== 'notice') await alertOnError(route, createdAt);
}

// For an AI reply that isn't the JSON we asked for. The parser's own message
// quotes the reply, which is about the veteran, so neither the row nor the
// console gets it. The length and stop reason are enough to see the usual
// cause: a reply cut off at its token limit (stop reason "max_tokens").
async function logUnreadableReply(route, response, menteeId) {
  const length = response.content[0].text.length;
  const err = new Error(`The AI reply could not be read (stop reason: ${response.stop_reason}, length: ${length})`);
  console.error(`${route}: ${err.message}`);
  await logError(route, 'POST', err, menteeId, 'error');
}

module.exports = { logError, logUnreadableReply };
