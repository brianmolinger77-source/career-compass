// Isolated tests for the staging seed script (THE-178 Stage 2).
// The address checks are plain functions and need no database. The rest runs
// the real seed and the real login and PIN routes against an in-memory database.
// Rules under test:
//   - production's host is refused, even if STAGING_DB_HOST names it
//   - any host other than STAGING_DB_HOST is refused
//   - a database holding anything but the seed accounts is refused, and
//     nothing is written
//   - a dry run writes nothing
//   - the seeded mentors can log in, and the seeded PINs work
//   - running the seed again resets the seed records

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { startServer, newClient, SERVER_DIR } = require('./helpers');
const { checkConnectionString, GuardError } = require('../seed/guard');
const { seedDatabase, readSettings } = require('../seed/seed-staging');

const STAGING = 'staging.example.mongodb.net';
const PROD = 'cluster0.2ekwwkb.mongodb.net';
const uri = (host) => `mongodb+srv://user:pass@${host}/careercompass?appName=x`;

const ENV = {
  STAGING_SUPERUSER_EMAIL: 'super@example.com',
  STAGING_SUPERUSER_PASSWORD: 'super-password-123',
  STAGING_MENTOR_EMAIL: 'mentor@example.com',
  STAGING_MENTOR_PASSWORD: 'mentor-password-123',
  MAYA_PIN: '111111',
  TEST_PIN: '222222',
  DATE_TEST_PIN: '333333'
};
const quiet = { log: () => {} };

// ── Locks 1 and 2: the address ───────────────────────────────────────────────

test('Address: production host is refused, even when STAGING_DB_HOST names it', () => {
  assert.throws(() => checkConnectionString(uri(PROD), PROD), GuardError);
  assert.throws(() => checkConnectionString(uri(PROD), STAGING), GuardError);
  assert.throws(() => checkConnectionString(uri('CLUSTER0.2ekwwkb.mongodb.net'), 'cluster0.2EKWWKB.mongodb.net'), GuardError);
});

test('Address: a host that does not match STAGING_DB_HOST is refused', () => {
  assert.throws(() => checkConnectionString(uri('other.example.mongodb.net'), STAGING), GuardError);
});

test('Address: missing settings and non-srv addresses are refused', () => {
  assert.throws(() => checkConnectionString('', STAGING), GuardError);
  assert.throws(() => checkConnectionString(uri(STAGING), ''), GuardError);
  assert.throws(() => checkConnectionString(`mongodb://user:pass@${STAGING}:27017/x`, STAGING), GuardError);
});

test('Address: the matching staging host is accepted', () => {
  assert.equal(checkConnectionString(uri(STAGING), STAGING), STAGING);
  assert.equal(checkConnectionString(uri(STAGING), ` ${STAGING.toUpperCase()} `), STAGING);
});

test('Settings: short passwords, bad PINs and a shared email are refused', () => {
  assert.throws(() => readSettings({ ...ENV, STAGING_MENTOR_PASSWORD: 'short' }), GuardError);
  assert.throws(() => readSettings({ ...ENV, MAYA_PIN: '12345' }), GuardError);
  assert.throws(() => readSettings({ ...ENV, STAGING_MENTOR_EMAIL: ENV.STAGING_SUPERUSER_EMAIL }), GuardError);
});

test('Settings: missing PINs are generated as 6 digits', () => {
  const s = readSettings({ ...ENV, MAYA_PIN: '', TEST_PIN: '', DATE_TEST_PIN: '' });
  assert.equal(s.generated.length, 3);
  for (const g of s.generated) assert.match(g.pin, /^\d{6}$/);
});

// ── Lock 3 and the seed itself, against an in-memory database ────────────────

let server;
let Mentee;
let Mentor;

before(async () => {
  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
});

after(async () => {
  if (server) await server.stop();
});

test('Dry run: passes the checks and writes nothing', async () => {
  await seedDatabase(ENV, { dryRun: true, ...quiet });
  assert.equal(await Mentee.countDocuments(), 0);
  assert.equal(await Mentor.countDocuments(), 0);
});

test('Seed: writes 2 mentors and 3 mentees, and the logins and PINs work', async () => {
  await seedDatabase(ENV, quiet);
  assert.equal(await Mentor.countDocuments(), 2);
  assert.equal(await Mentee.countDocuments(), 3);

  const c = newClient(server.baseUrl);
  const login = await c.request('POST', '/api/mentor/login', { email: ENV.STAGING_SUPERUSER_EMAIL, password: ENV.STAGING_SUPERUSER_PASSWORD });
  assert.equal(login.status, 200);
  assert.equal(login.data.role, 'superuser');

  const v = newClient(server.baseUrl);
  const pin = await v.request('POST', '/api/mentee/maya-chen/verify-pin', { pin: ENV.MAYA_PIN });
  assert.equal(pin.status, 200);
  assert.equal(pin.data.verified, true);

  const maya = await Mentee.findOne({ id: 'maya-chen' }).lean();
  assert.equal(maya.roles.length, 3);
  assert.equal(maya.mentorId, 'brian-olinger');
});

test('Seed again: resets the seed records to their starting point', async () => {
  await Mentee.updateOne({ id: 'maya-chen' }, { $set: { passions: 'changed by a test run' } });
  await seedDatabase(ENV, quiet);
  const maya = await Mentee.findOne({ id: 'maya-chen' }).lean();
  assert.notEqual(maya.passions, 'changed by a test run');
  assert.equal(await Mentee.countDocuments(), 3);
});

test('Lock 3: a database holding a real-looking veteran is refused, and nothing is written', async () => {
  await Mentee.updateOne({ id: 'maya-chen' }, { $set: { passions: 'marker before refusal' } });
  await Mentee.create({ id: 'some-real-veteran', name: 'Some Real Veteran' });

  await assert.rejects(seedDatabase(ENV, quiet), GuardError);
  await assert.rejects(seedDatabase(ENV, { dryRun: true, ...quiet }), GuardError);

  const maya = await Mentee.findOne({ id: 'maya-chen' }).lean();
  assert.equal(maya.passions, 'marker before refusal', 'the refused run must not have reset Maya');
  assert.equal(await Mentee.countDocuments(), 4);
  await Mentee.deleteOne({ id: 'some-real-veteran' });
});

test('Lock 3: an unknown mentor account is refused too', async () => {
  await Mentor.create({ id: 'someone-else', name: 'Someone Else', email: 'else@example.com', passwordHash: 'x' });
  await assert.rejects(seedDatabase(ENV, quiet), GuardError);
  await Mentor.deleteOne({ id: 'someone-else' });
});
