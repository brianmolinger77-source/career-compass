// Isolated tests for the check-in rehearsal (THE-188), which plays the six
// weeks in the test region. Emails are caught, so nothing is sent.
//   - it exists only on a preview, and only for a signed-in superuser
//   - seven steps send the six emails, and answers reach the next summary
//   - every email goes to the superuser's own address
//   - other veterans' dates and emails are left alone
//   - starting again works, even after the veteran pressed stop

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { startServer, newClient, SERVER_DIR } = require('./helpers');
const bcrypt = require('bcrypt');

const ROUTE = '/api/cron/check-ins/rehearse';
const PASSWORD = 'isolated-password';
const realFetch = globalThis.fetch;
let server;
let Mentor, Mentee, CheckInPlan, CheckInForm, CheckInSummary;
let emails = [];

before(async () => {
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
    emails.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  server = await startServer();
  const model = (name) => require(path.join(SERVER_DIR, 'models', name));
  Mentor = model('Mentor');
  Mentee = model('Mentee');
  ({ CheckInPlan, CheckInForm, CheckInSummary } = model('CheckIn'));
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await server.stop();
});

beforeEach(async () => {
  emails = [];
  process.env.VERCEL_ENV = 'preview';
  process.env.VERCEL_BRANCH_URL = 'preview.example.app';
  await Promise.all([Mentor, Mentee, CheckInPlan, CheckInForm, CheckInSummary].map((m) => m.deleteMany({})));
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash, role: 'superuser' });
  await Mentor.create({ id: 'other', name: 'Other', email: 'other@example.com', passwordHash });
  await Mentee.create({ id: 'maya-chen', name: 'Maya Chen', mentorId: 'boss', pin: '123456', updatedAt: new Date() });
});

async function signIn(id) {
  const client = newClient(server.baseUrl);
  const res = await client.request('POST', '/api/mentor/login', { email: `${id}@example.com`, password: PASSWORD });
  assert.equal(res.status, 200);
  return client;
}
const tokenIn = (email) => email.text.match(/https:\/\/preview\.example\.app\/check-in\/([0-9a-f]{64})/)[1];
const checkInEmails = () => emails.filter((e) => !e.subject.includes('summary'));
const summaries = () => emails.filter((e) => e.subject.includes('summary'));

test('It exists only on a preview, and only for a signed-in superuser', async () => {
  const boss = await signIn('boss');
  for (const client of [newClient(server.baseUrl), await signIn('other')]) {
    assert.equal((await client.request('POST', ROUTE, { restart: true })).status, 404);
  }
  for (const env of ['production', 'development', undefined]) {
    if (env) process.env.VERCEL_ENV = env;
    else delete process.env.VERCEL_ENV;
    assert.equal((await boss.request('POST', ROUTE, { restart: true })).status, 404);
  }
  assert.equal(emails.length, 0);
  assert.equal(await CheckInPlan.countDocuments(), 0);
});

test('Seven steps play the six weeks, and answers reach the next summary', async () => {
  const boss = await signIn('boss');
  const visitor = newClient(server.baseUrl);
  const play = async (restart) => assert.equal((await boss.request('POST', ROUTE, { restart })).status, 200);

  await play(true);
  assert.match(checkInEmails()[0].text, /^Hi Maya,/);
  assert.match(summaries()[0].text, /Maya Chen\nStalled: no change to their record/);
  const first = `/api/check-in/${tokenIn(checkInEmails()[0])}`;
  assert.equal((await visitor.request('GET', first)).data.week, 1);
  assert.equal((await visitor.request('POST', first, { answers: ['Added a role', '', ''] })).status, 200);
  await play(false);
  assert.match(summaries()[1].text, /Week 1 answers[^]*Added a role/);
  assert.match(summaries()[1].text, /Maya Chen\nAnswered, but no change to their record/);
  for (let i = 0; i < 4; i++) await play(false);
  assert.ok(!summaries()[2].text.includes('Added a role'), 'an answer was repeated in a later summary');

  // Two weeks on, the first link has closed. The newest one is still open.
  const second = `/api/check-in/${tokenIn(checkInEmails()[1])}`;
  assert.equal((await visitor.request('GET', second)).data.error, 'expired');
  const last = `/api/check-in/${tokenIn(checkInEmails()[5])}`;
  assert.equal((await visitor.request('POST', last, { answers: ['A good fit', '', 'Yes'] })).status, 200);
  await play(false);
  await play(false);

  assert.deepEqual(checkInEmails().map((e) => e.subject), [
    'Career Compass: week 1 check-in', 'Career Compass: week 2 check-in', 'Career Compass: week 3 check-in',
    'Career Compass: week 4 check-in', 'Career Compass: week 5 check-in', 'Career Compass: your last check-in'
  ]);
  assert.equal(summaries().length, 7);
  assert.match(summaries()[6].text, /Their 6 check-ins are done[^]*Week 6 answers[^]*A good fit/);
  assert.ok(emails.every((e) => [].concat(e.to).join() === 'boss@example.com'));
});

test('Other veterans are left alone', async () => {
  const startedAt = new Date();
  await Mentee.create({ id: 'vet', name: 'Vet', email: 'vet@example.com', mentorId: 'other', pin: '123456' });
  await CheckInPlan.create({ menteeId: 'vet', active: true, startedAt });
  const boss = await signIn('boss');
  for (let i = 0; i < 3; i++) await boss.request('POST', ROUTE, { restart: i === 0 });
  assert.equal((await CheckInPlan.findOne({ menteeId: 'vet' })).startedAt.getTime(), startedAt.getTime());
  assert.equal((await Mentee.findOne({ id: 'vet' })).email, 'vet@example.com');
  assert.ok(emails.every((e) => [].concat(e.to).join() === 'boss@example.com'));
});

test('Starting again works, even after the veteran pressed stop', async () => {
  const boss = await signIn('boss');
  await boss.request('POST', ROUTE, { restart: true });
  await newClient(server.baseUrl).request('POST', `/api/check-in/${tokenIn(checkInEmails()[0])}/stop`);
  await boss.request('POST', ROUTE, { restart: false });
  assert.equal(checkInEmails().length, 1);
  await boss.request('POST', ROUTE, { restart: true });
  assert.deepEqual(checkInEmails().map((e) => e.subject), ['Career Compass: week 1 check-in', 'Career Compass: week 1 check-in']);
});
