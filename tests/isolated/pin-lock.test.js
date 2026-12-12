// Isolated tests for the veteran PIN gate (THE-170 Stage 1).
// Runs the real route code in server/routes/mentee.js and mentor.js against an
// in-memory database. Rules under test (project instructions, Section 2.2):
//   - PIN must be a string of exactly 6 digits (400 otherwise)
//   - an empty stored PIN can never match
//   - each attempt is counted in the database BEFORE comparing
//   - 5 wrong tries lock for 15 minutes, then 60, then 1,440 (the cap)
//   - even the right PIN is refused while locked (429)
//   - a mentor's Set / Reset PIN clears the lock
//   - no response ever carries the pin field

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcrypt');
const { startServer, newClient, hasKeyDeep, SERVER_DIR } = require('./helpers');

let server;
let Mentee;
let Mentor;
const RIGHT = '123456';
const WRONG = '000000';

before(async () => {
  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  const hash = await bcrypt.hash('owner-password', 4);
  await Mentor.create({ id: 'owner', name: 'Owner Mentor', email: 'owner@example.com', passwordHash: hash, role: 'mentor' });
  await Mentor.create({ id: 'other', name: 'Other Mentor', email: 'other@example.com', passwordHash: hash, role: 'mentor' });
});

after(async () => {
  if (server) await server.stop();
});

async function makeMentee(id, pin = RIGHT) {
  await Mentee.create({ id, name: id, pin, mentorId: 'owner' });
}

async function lockFields(id) {
  return Mentee.findOne({ id }).select('+pinFailedAttempts +pinLockLevel +pinLockedUntil').lean();
}

async function expireLock(id) {
  await Mentee.updateOne({ id }, { $set: { pinLockedUntil: new Date(Date.now() - 1000) } });
}

function guess(client, id, pin) {
  return client.request('POST', `/api/mentee/${id}/verify-pin`, { pin });
}

test('PIN format: anything but a 6-digit string gets 400', async () => {
  await makeMentee('format-check');
  const c = newClient(server.baseUrl);
  for (const bad of [undefined, '', '12345', '1234567', 'abcdef', 123456, [], ['123456'], { pin: '123456' }]) {
    const r = await guess(c, 'format-check', bad);
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
  }
  const f = await lockFields('format-check');
  assert.equal(f.pinFailedAttempts, 0, 'a rejected format must not count as an attempt');
});

test('Unknown mentee gets 404', async () => {
  const r = await guess(newClient(server.baseUrl), 'does-not-exist', RIGHT);
  assert.equal(r.status, 404);
});

test('An empty stored PIN never matches', async () => {
  await makeMentee('empty-pin', '');
  const r = await guess(newClient(server.baseUrl), 'empty-pin', WRONG);
  assert.equal(r.status, 200);
  assert.equal(r.data.verified, false);
});

test('Wrong tries count down, and tries left show from the third try', async () => {
  await makeMentee('countdown');
  const c = newClient(server.baseUrl);
  const expected = [4, 3, 2, 1];
  for (const left of expected) {
    const r = await guess(c, 'countdown', WRONG);
    assert.equal(r.status, 200);
    assert.equal(r.data.verified, false);
    assert.equal(r.data.triesLeft, left);
    assert.equal(r.data.nextLockMinutes, 15);
  }
});

test('The 5th wrong try locks for 15 minutes, and the right PIN is refused while locked', async () => {
  await makeMentee('lock-15');
  const c = newClient(server.baseUrl);
  for (let i = 0; i < 4; i++) await guess(c, 'lock-15', WRONG);
  const fifth = await guess(c, 'lock-15', WRONG);
  assert.equal(fifth.status, 429);
  assert.equal(fifth.data.locked, true);
  assert.equal(fifth.data.minutesLeft, 15);

  const right = await guess(c, 'lock-15', RIGHT);
  assert.equal(right.status, 429, 'the right PIN must be refused while locked');
  assert.equal(right.data.verified, false);

  const read = await c.request('GET', '/api/mentee/lock-15');
  assert.deepEqual(read.data, { id: 'lock-15', requiresPin: true }, 'a locked session must see only the stub');

  const f = await lockFields('lock-15');
  assert.equal(f.pinLockLevel, 1);
  const minutesAhead = (new Date(f.pinLockedUntil).getTime() - Date.now()) / 60000;
  assert.ok(minutesAhead > 14 && minutesAhead <= 15, `lock should end about 15 minutes out, got ${minutesAhead}`);
});

test('Locks step up 15, 60, 1,440 minutes and stay capped at 1,440', async () => {
  await makeMentee('escalate');
  const c = newClient(server.baseUrl);
  const seen = [];
  for (let round = 0; round < 4; round++) {
    let last;
    for (let i = 0; i < 5; i++) last = await guess(c, 'escalate', WRONG);
    seen.push(last.data.minutesLeft);
    await expireLock('escalate');
  }
  assert.deepEqual(seen, [15, 60, 1440, 1440]);
});

test('The right PIN after a lock ends verifies and resets the counter and level', async () => {
  await makeMentee('recover');
  const c = newClient(server.baseUrl);
  let fifth;
  for (let i = 0; i < 5; i++) fifth = await guess(c, 'recover', WRONG);
  assert.equal(fifth.status, 429, 'precondition: the 5th wrong try must lock the account');
  await expireLock('recover');
  const r = await guess(c, 'recover', RIGHT);
  assert.equal(r.status, 200);
  assert.equal(r.data.verified, true);
  const f = await lockFields('recover');
  assert.equal(f.pinFailedAttempts, 0);
  assert.equal(f.pinLockLevel, 0);
  assert.equal(f.pinLockedUntil, null);

  const read = await c.request('GET', '/api/mentee/recover');
  assert.equal(read.data.name, 'recover', 'a verified session gets the full record');
  assert.equal(hasKeyDeep(read.data, 'pin'), false, 'the full record must not carry pin');
});

test('A burst of 12 parallel wrong guesses cannot get past the limit', async () => {
  await makeMentee('burst');
  const c = newClient(server.baseUrl);
  const results = await Promise.all(Array.from({ length: 12 }, () => guess(c, 'burst', WRONG)));
  const notLocked = results.filter((r) => r.status === 200).length;
  const locked = results.filter((r) => r.status === 429).length;
  assert.ok(notLocked <= 4, `at most 4 guesses may get a normal wrong-PIN reply, got ${notLocked}`);
  assert.equal(notLocked + locked, 12);
  const right = await guess(c, 'burst', RIGHT);
  assert.equal(right.status, 429, 'after the burst the account must be locked');
});

test('Owning mentor Set / Reset PIN clears the lock; another mentor gets 403', async () => {
  await makeMentee('reset-by-mentor');
  const v = newClient(server.baseUrl);
  let fifth;
  for (let i = 0; i < 5; i++) fifth = await guess(v, 'reset-by-mentor', WRONG);
  assert.equal(fifth.status, 429, 'precondition: the 5th wrong try must lock the account');

  const other = newClient(server.baseUrl);
  await other.request('POST', '/api/mentor/login', { email: 'other@example.com', password: 'owner-password' });
  const denied = await other.request('PUT', '/api/mentor/mentee/reset-by-mentor/pin', { pin: '654321' });
  assert.equal(denied.status, 403);

  const owner = newClient(server.baseUrl);
  const login = await owner.request('POST', '/api/mentor/login', { email: 'owner@example.com', password: 'owner-password' });
  assert.equal(login.status, 200);
  const reset = await owner.request('PUT', '/api/mentor/mentee/reset-by-mentor/pin', { pin: '654321' });
  assert.equal(reset.status, 200);

  const r = await guess(v, 'reset-by-mentor', '654321');
  assert.equal(r.status, 200);
  assert.equal(r.data.verified, true);
});

test('No verify-pin response carries the pin field', async () => {
  await makeMentee('no-leak');
  const c = newClient(server.baseUrl);
  const replies = [];
  for (let i = 0; i < 5; i++) replies.push(await guess(c, 'no-leak', WRONG));
  replies.push(await guess(c, 'no-leak', RIGHT));
  for (const r of replies) assert.equal(hasKeyDeep(r.data, 'pin'), false);
});
