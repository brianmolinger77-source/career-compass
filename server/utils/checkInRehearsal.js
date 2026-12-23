const Mentee = require('../models/Mentee');
const { CheckInPlan, CheckInForm, CheckInSummary } = require('../models/CheckIn');
const { runCheckIns } = require('./checkInRun');

// Rehearses the weekly check-ins in the test region (THE-188). Instead of
// pretending it is a later date, each step moves the saved dates back a week
// and then does a normal run. The emails, links and answers all behave exactly
// as they would for a real veteran. Only the preview route in routes/cron.js
// calls this.

const VETERAN = 'maya-chen'; // a made-up veteran
const WEEK = 7 * 24 * 60 * 60 * 1000;

// Uses the database driver directly: Mongoose needs an opt-in for updates that
// compute a new value from the old one. An empty date stays empty.
function moveBackAWeek(Model, filter, fields) {
  const set = Object.fromEntries(fields.map((field) => [field, { $subtract: [`$${field}`, WEEK] }]));
  return Model.collection.updateMany(filter, [{ $set: set }]);
}

// Every email goes to the superuser who asked, never to an address passed in.
async function rehearseWeek(superuser, restart) {
  const veteran = { menteeId: VETERAN };
  const mentor = { mentorId: superuser.id };
  if (restart) {
    const { matchedCount } = await Mentee.updateOne({ id: VETERAN, ...mentor }, { $set: { email: superuser.email } });
    if (!matchedCount) throw new Error(`${VETERAN} is not one of this superuser's veterans`);
    await Promise.all([CheckInPlan.deleteMany(veteran), CheckInForm.deleteMany(veteran), CheckInSummary.deleteMany(mentor)]);
    await CheckInPlan.create({ ...veteran, active: true, startedAt: new Date() });
  }
  await moveBackAWeek(CheckInPlan, veteran, ['startedAt', 'lastSentAt', 'stoppedAt']);
  await moveBackAWeek(CheckInForm, veteran, ['createdAt', 'expiresAt', 'submittedAt']);
  await moveBackAWeek(CheckInSummary, mentor, ['lastSentAt']);
  await moveBackAWeek(Mentee, { id: VETERAN }, ['updatedAt']);
  return runCheckIns();
}

module.exports = { rehearseWeek };
