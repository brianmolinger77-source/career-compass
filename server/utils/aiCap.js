const AiCount = require('../models/AiCount');
const { logError } = require('./errorLog');

// Limits on AI requests, so a stuck page or misuse can't run up the bill
// (THE-36). A monthly spend limit in the Anthropic Console stands behind them.
//
// The heaviest day seen on a real person's record is 25 requests (June 2026).
const DAILY_CAPS = { veteran: 50, app: 150 };

// The test region is higher because each deep test makes 11 AI requests on one
// veteran's record. Its Anthropic key has its own $10 monthly limit.
const TEST_REGION_CAPS = { veteran: 500, app: 500 };

// Instructions and the veteran's text together. The largest request seen is
// about 9,000 tokens, or roughly 36,000 characters.
const MAX_REQUEST_CHARACTERS = 100000;

// The daily wording was approved by Brian on December 26, 2026.
const MESSAGES = {
  daily: "You've reached today's limit for AI feedback. Your work is saved, and you can keep writing. AI feedback will be back tomorrow.",
  size: 'That is more text than the AI can read at once. Shorten it and try again.'
};

class AiLimitError extends Error {
  constructor(limit) {
    super(MESSAGES[limit]);
    this.limit = limit;
  }
}

function dailyCaps() {
  return process.env.VERCEL_ENV === 'preview' ? TEST_REGION_CAPS : DAILY_CAPS;
}

// The date in Eastern time, so the counts start over at midnight there.
function easternDay(now) {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

// Adds one and returns the new total. One atomic step, so requests at the same
// moment can't both take the last place.
async function addOne(key, now) {
  const row = await AiCount.findOneAndUpdate(
    { _id: key },
    { $inc: { count: 1 }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: 'after' }
  ).lean();
  return row.count;
}

// Call this right before every AI request. It throws an AiLimitError when the
// request must not be sent. It counts first, so requests that fail count too:
// Anthropic can charge for those.
async function claimAiRequest(menteeId, params) {
  const size = params.system.length + params.messages.reduce((sum, m) => sum + m.content.length, 0);
  if (size > MAX_REQUEST_CHARACTERS) throw new AiLimitError('size');

  const now = new Date();
  const day = easternDay(now);
  const caps = dailyCaps();
  // The veteran's count comes first, so one stuck page can't use up everyone's.
  for (const [who, key] of [['veteran', `${day}:veteran:${menteeId}`], ['app', `${day}:app`]]) {
    const count = await addOne(key, now);
    if (count <= caps[who]) continue;
    // Only the first refusal of the day is saved and emailed.
    if (count === caps[who] + 1) {
      const label = who === 'app' ? 'Daily AI limit reached for the whole app' : 'Daily AI limit reached for one veteran';
      await logError(label, 'POST', new Error(`${label} (${caps[who]} requests)`), who === 'app' ? '' : menteeId, 'error');
    }
    throw new AiLimitError('daily');
  }
}

// For the top of a route's catch block. Answers the browser and returns true
// when the error is one of these limits, which is not a fault.
function answeredAiLimit(err, res) {
  if (!(err instanceof AiLimitError)) return false;
  res.status(err.limit === 'daily' ? 429 : 413).json({ error: err.message, limit: err.limit });
  return true;
}

module.exports = { claimAiRequest, answeredAiLimit, AiLimitError, easternDay, DAILY_CAPS, TEST_REGION_CAPS, MAX_REQUEST_CHARACTERS, MESSAGES };
