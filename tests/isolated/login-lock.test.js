// Isolated tests for the mentor login attempt limit (THE-170 Stage 2).
// Runs the real route code in server/routes/mentor.js against an in-memory
// database. Rules under test (project instructions, Section 2.2):
//   - email and password must both be strings (400 otherwise)
//   - an unknown email returns the ordinary 401 and never locks anything
//   - a deactivated mentor gets 'Account is deactivated' and is never counted
//   - wrong-password replies never reveal tries left
//   - 5 wrong tries lock for 15 minutes, then 60, then 1,440 (the cap)
//   - even the right password is refused while locked (429)
//   - completing the emailed password reset clears the lock

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { startServer, newClient, SERVER_DIR } = require('./helpers');

let server;
let Mentor;
const RIGHT = 'right-password';
const WRONG = 'wrong-password';

before(async () => {
  server = await startServer();
  Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
});

after(async () => {
  if (server) await server.stop();
});

async function makeMentor(id, opts = {}) {
  const passwordHash = await bcrypt.hash(RIGHT, 4);
  await Mentor.create({ id, name: id, email: `${id}@example.com`, passwordHash, role: 'mentor', isActive: opts.isActive !== false });
}

async function lockFields(id) {
  return Mentor.findOne({ id }).select('+loginFailedAttempts +loginLockLevel +loginLockedUntil').lean();
}

async function expireLock(id) {
  await Mentor.updateOne({ id }, { $set: { loginLockedUntil: new Date(Date.now() - 1000) } });
}

function login(client, id, password) {
  return client.request('POST', '/api/mentor/login', { email: `${id}@example.com`, password });
}

test('Login format: missing or non-string fields get 400', async () => {
  const c = newClient(server.baseUrl);
  for (const body of [{}, { email: 'a@example.com' }, { password: 'x' }, { email: ['a@example.com'], password: 'x' }, { email: 'a@example.com', password: 12345678 }]) {
    const r = await c.request('POST', '/api/mentor/login', body);
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
});

test('Unknown email: always 401, never locks', async () => {
  const c = newClient(server.baseUrl);
  for (let i = 0; i < 8; i++) {
    const r = await c.request('POST', '/api/mentor/login', { email: 'nobody@example.com', password: WRONG });
    assert.equal(r.status, 401);
    assert.equal(r.data.error, 'Invalid email or password');
  }
});

test('Deactivated mentor: told so, and never counted', async () => {
  await makeMentor('inactive', { isActive: false });
  const c = newClient(server.baseUrl);
  for (let i = 0; i < 6; i++) {
    const r = await login(c, 'inactive', WRONG);
    assert.equal(r.status, 401);
    assert.equal(r.data.error, 'Account is deactivated');
  }
  const f = await lockFields('inactive');
  assert.equal(f.loginFailedAttempts, 0);
});

test('Wrong passwords give the generic 401 with no tries-left hint', async () => {
  await makeMentor('generic');
  const c = newClient(server.baseUrl);
  for (let i = 0; i < 4; i++) {
    const r = await login(c, 'generic', WRONG);
    assert.equal(r.status, 401);
    assert.deepEqual(r.data, { error: 'Invalid email or password' });
  }
});

test('The 5th wrong try locks for 15 minutes, and the right password is refused while locked', async () => {
  await makeMentor('lock-15');
  const c = newClient(server.baseUrl);
  for (let i = 0; i < 4; i++) await login(c, 'lock-15', WRONG);
  const fifth = await login(c, 'lock-15', WRONG);
  assert.equal(fifth.status, 429);
  assert.equal(fifth.data.locked, true);
  assert.equal(fifth.data.minutesLeft, 15);

  const right = await login(c, 'lock-15', RIGHT);
  assert.equal(right.status, 429, 'the right password must be refused while locked');
  const check = await c.request('GET', '/api/mentor/check');
  assert.equal(check.data.authenticated, false);
});

test('Locks step up 15, 60, 1,440 minutes and stay capped at 1,440', async () => {
  await makeMentor('escalate');
  const c = newClient(server.baseUrl);
  const seen = [];
  for (let round = 0; round < 4; round++) {
    let last;
    for (let i = 0; i < 5; i++) last = await login(c, 'escalate', WRONG);
    seen.push(last.data.minutesLeft);
    await expireLock('escalate');
  }
  assert.deepEqual(seen, [15, 60, 1440, 1440]);
});

test('The right password after a lock ends logs in and resets the counter and level', async () => {
  await makeMentor('recover');
  const c = newClient(server.baseUrl);
  let fifth;
  for (let i = 0; i < 5; i++) fifth = await login(c, 'recover', WRONG);
  assert.equal(fifth.status, 429, 'precondition: the 5th wrong try must lock the account');
  await expireLock('recover');
  const r = await login(c, 'recover', RIGHT);
  assert.equal(r.status, 200);
  assert.equal(r.data.success, true);
  const f = await lockFields('recover');
  assert.equal(f.loginFailedAttempts, 0);
  assert.equal(f.loginLockLevel, 0);
  assert.equal(f.loginLockedUntil, null);
});

test('A burst of 12 parallel wrong passwords cannot get past the limit', async () => {
  await makeMentor('burst');
  const c = newClient(server.baseUrl);
  const results = await Promise.all(Array.from({ length: 12 }, () => login(c, 'burst', WRONG)));
  const plain = results.filter((r) => r.status === 401).length;
  const locked = results.filter((r) => r.status === 429).length;
  assert.ok(plain <= 4, `at most 4 tries may get the plain 401, got ${plain}`);
  assert.equal(plain + locked, 12);
  const right = await login(c, 'burst', RIGHT);
  assert.equal(right.status, 429, 'after the burst the account must be locked');
});

test('Completing the emailed password reset clears the lock', async () => {
  await makeMentor('reset');
  const c = newClient(server.baseUrl);
  let fifth;
  for (let i = 0; i < 5; i++) fifth = await login(c, 'reset', WRONG);
  assert.equal(fifth.status, 429, 'precondition: the 5th wrong try must lock the account');

  // Stand in for the email: plant a known reset token the way forgot-password stores it.
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  await Mentor.updateOne({ id: 'reset' }, { $set: { resetPasswordTokenHash: tokenHash, resetPasswordExpiresAt: new Date(Date.now() + 3600000) } });

  const reset = await c.request('POST', '/api/mentor/reset-password', { token: rawToken, newPassword: 'brand-new-password' });
  assert.equal(reset.status, 200);

  const r = await c.request('POST', '/api/mentor/login', { email: 'reset@example.com', password: 'brand-new-password' });
  assert.equal(r.status, 200, 'the reset must clear the lock');
  const f = await lockFields('reset');
  assert.equal(f.loginLockLevel, 0);
});
