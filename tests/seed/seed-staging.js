#!/usr/bin/env node
// Fills the STAGING database with test accounts (THE-178 Stage 2).
//
// What it makes: two mentors (a superuser and a regular mentor) and three
// made-up veterans (Maya Chen, Alex Rivera at test-mentee, and Date Test).
// Running it again resets those five records to a clean starting point.
// It touches nothing else.
//
// It never reads MONGODB_URI or the .env file. Both hold the PRODUCTION
// address, and this script must never be able to pick that up by accident.
//
// Settings, all read from the environment at run time:
//   MONGODB_URI_STAGING         the staging address (mongodb+srv://...)
//   STAGING_DB_HOST             the staging host, e.g. staging.1jzbcwn.mongodb.net
//   STAGING_SUPERUSER_EMAIL     STAGING_SUPERUSER_PASSWORD
//   STAGING_MENTOR_EMAIL        STAGING_MENTOR_PASSWORD
//   MAYA_PIN, TEST_PIN, DATE_TEST_PIN   optional; 6 digits. Any left out are
//                                       generated and printed once at the end.
//
// Usage:
//   npm run seed:staging -- --dry-run    checks everything, writes nothing
//   npm run seed:staging                 writes the seed records

const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const { MENTORS, MENTEES } = require('./fixtures');
const { checkConnectionString, checkOnlySeedRecords, GuardError } = require('./guard');

const SERVER_DIR = path.join(__dirname, '..', '..', 'server');
const MIN_PASSWORD_LENGTH = 12;

function randomPin() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// Checks every setting the seed needs before anything is written.
function readSettings(env) {
  const mentors = MENTORS.map((m) => {
    const email = (env[m.emailVar] || '').trim().toLowerCase();
    const password = env[m.passwordVar] || '';
    if (!email.includes('@')) throw new GuardError(`${m.emailVar} is not set to an email address.`);
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new GuardError(`${m.passwordVar} must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    return { ...m, email, password };
  });
  if (mentors[0].email === mentors[1].email) {
    throw new GuardError('The two staging mentors need different email addresses.');
  }

  const generated = [];
  const mentees = MENTEES.map((m) => {
    let pin = (env[m.pinVar] || '').trim();
    if (!pin) {
      pin = randomPin();
      generated.push({ id: m.record.id, pinVar: m.pinVar, pin });
    } else if (!/^\d{6}$/.test(pin)) {
      throw new GuardError(`${m.pinVar} must be exactly 6 digits.`);
    }
    return { ...m, pin };
  });

  return { mentors, mentees, generated };
}

// Writes the seed records. Expects mongoose to be connected already, so the
// automatic tests can run it against an in-memory database.
async function seedDatabase(env, { dryRun = false, log = console.log } = {}) {
  const Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  const settings = readSettings(env);

  const menteeIds = settings.mentees.map((m) => m.record.id);
  const mentorIds = settings.mentors.map((m) => m.id);
  await checkOnlySeedRecords(Mentee, Mentor, menteeIds, mentorIds);
  log('All three safety checks passed.');

  if (dryRun) {
    log('Dry run: nothing was written. These would be reset:');
    log(`  mentors: ${mentorIds.join(', ')}`);
    log(`  mentees: ${menteeIds.join(', ')}`);
    return settings;
  }

  const now = new Date();
  await Mentor.deleteMany({ id: { $in: mentorIds } });
  await Mentee.deleteMany({ id: { $in: menteeIds } });

  for (const m of settings.mentors) {
    await Mentor.create({
      id: m.id,
      name: m.name,
      email: m.email,
      passwordHash: await bcrypt.hash(m.password, 10),
      role: m.role,
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
  }
  for (const m of settings.mentees) {
    await Mentee.create({ ...m.record, pin: m.pin, createdAt: now, updatedAt: now });
  }

  log(`Wrote ${settings.mentors.length} mentors and ${settings.mentees.length} mentees.`);
  return settings;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  try {
    const host = checkConnectionString(process.env.MONGODB_URI_STAGING, process.env.STAGING_DB_HOST);
    readSettings(process.env); // fail on a missing setting before connecting
    console.log(`Connecting to ${host} (database "test", the name the app uses)...`);
    await mongoose.connect(process.env.MONGODB_URI_STAGING, { dbName: 'test', serverSelectionTimeoutMS: 15000 });

    const settings = await seedDatabase(process.env, { dryRun });

    if (!dryRun && settings.generated.length) {
      console.log('\nGenerated PINs. Save these in your password manager now; they are not shown again:');
      for (const g of settings.generated) console.log(`  ${g.id}: ${g.pin}   (${g.pinVar})`);
    }
    console.log('Done.');
  } catch (err) {
    if (err instanceof GuardError) {
      console.error(`STOPPED. ${err.message}`);
    } else {
      console.error('STOPPED by an unexpected error:', err.message);
    }
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main();

module.exports = { seedDatabase, readSettings };
