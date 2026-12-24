// Isolated tests for the two addresses an outside monitor watches, and for
// alerts held back by the one-an-hour limit (THE-181, second change).
// db-recovery.test.js covers the health address during a database outage.
// Emails are caught on their way out. Rules under test:
//   - /api/health answers 200 while the database answers
//   - /api/health/check-ins answers 200 only if the daily job finished in the
//     last 26 hours, and says nothing else about the job
//   - a refused or failed run doesn't count as finished
//   - the daily job emails errors nobody was told about, and only those

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { startServer, SERVER_DIR } = require('./helpers');

const HOUR = 60 * 60 * 1000;
const SECRET = 'isolated-cron-secret';
const realFetch = globalThis.fetch;
let server;
let Mentor, ErrorLog, AlertState, JobRun, CheckInPlan;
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
  ErrorLog = model('ErrorLog');
  AlertState = model('AlertState');
  JobRun = model('JobRun');
  ({ CheckInPlan } = model('CheckIn'));
});

after(async () => {
  globalThis.fetch = realFetch;
  delete process.env.VERCEL_ENV;
  if (server) await server.stop();
});

beforeEach(async () => {
  emails = [];
  process.env.CRON_SECRET = SECRET;
  process.env.VERCEL_ENV = 'production';
  await Promise.all([Mentor, ErrorLog, AlertState, JobRun, CheckInPlan].map((m) => m.deleteMany({})));
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash: 'x', role: 'superuser' });
});

const get = async (urlPath, headers = {}) => {
  const res = await realFetch(server.baseUrl + urlPath, { headers });
  return { status: res.status, data: await res.json(), cache: res.headers.get('cache-control') };
};
const runJob = (secret = SECRET) => get('/api/cron/check-ins', { authorization: `Bearer ${secret}` });
const saveError = (route, ago, severity = 'error') => ErrorLog.create({ route, method: 'GET', errorMessage: 'x', severity, createdAt: new Date(Date.now() - ago) });

test('Health: answers 200 while the database answers, and is never cached', async () => {
  const r = await get('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true });
  assert.match(r.cache, /no-store/);
});

test('Daily job: 503 until it has finished, then 200, then 503 once 26 hours pass', async () => {
  assert.equal((await get('/api/health/check-ins')).status, 503);
  assert.equal((await runJob()).status, 200);
  const r = await get('/api/health/check-ins');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true });
  // Vercel may start the job at any minute of its hour, so 25 hours is normal.
  await JobRun.updateOne({ _id: 'check-ins' }, { $set: { finishedAt: new Date(Date.now() - 25 * HOUR) } });
  assert.equal((await get('/api/health/check-ins')).status, 200);
  await JobRun.updateOne({ _id: 'check-ins' }, { $set: { finishedAt: new Date(Date.now() - 26 * HOUR - 1000) } });
  assert.equal((await get('/api/health/check-ins')).status, 503);
});

test('Daily job: a refused or failed run does not count as finished', async (t) => {
  assert.equal((await runJob('wrong')).status, 401);
  assert.equal((await get('/api/health/check-ins')).status, 503);
  t.mock.method(CheckInPlan, 'find', () => { throw new Error('planted'); });
  assert.equal((await runJob()).status, 500);
  assert.equal((await get('/api/health/check-ins')).status, 503);
});

test('Held-back errors: the daily job emails them once', async () => {
  await AlertState.create({ _id: 'errors', lastSentAt: new Date(Date.now() - 3 * HOUR) });
  await saveError('GET /api/already-told', 4 * HOUR);
  await saveError('GET /api/held-back', 2.5 * HOUR);
  await runJob();
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /1 error$/);
  assert.match(emails[0].text, /held-back/);
  assert.doesNotMatch(emails[0].text, /already-told|just failed/);
  await runJob();
  assert.equal(emails.length, 1);
});

test('Held-back errors: a quiet day, a lockout, or an alert in the last hour sends nothing', async () => {
  await runJob();
  await saveError('POST /api/mentor/login', 2 * HOUR, 'notice');
  await runJob();
  assert.equal(emails.length, 0);
  await AlertState.create({ _id: 'errors', lastSentAt: new Date(Date.now() - 0.5 * HOUR) });
  await saveError('GET /api/held-back', 0.25 * HOUR);
  await runJob();
  assert.equal(emails.length, 0);
});
