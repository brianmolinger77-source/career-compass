// Isolated tests for lasting error logs and the alert email (THE-181, with
// THE-161, THE-118 and THE-190).
// Emails are caught on their way out, and a local stand-in answers for the AI
// service, so nothing leaves the machine. Rules under test:
//   - every AI endpoint that can't read its reply saves a row, and neither the
//     row nor the console carries any of the reply's text
//   - the first error emails the active superusers, then at most one an hour
//   - the email carries no veteran's ID and no error text
//   - a refused alert is tried again on the next error
//   - lockouts are saved but never emailed
//   - a refused password-reset email is saved, and the mentor can ask again
//   - old rows expire: errors after 90 days, AI usage after 400

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const SECRET_TEXT = 'Led 40 soldiers';
const PASSWORD = 'right-password';

const realFetch = globalThis.fetch;
let aiServer;
let server;
let newClient, SERVER_DIR;
let Mentor, Mentee, ErrorLog, ApiUsageLog, AlertState, logError;
let emails = [];
let refuse = () => false;

before(async () => {
  // Broken JSON right where the veteran's words start, so the parser quotes them.
  aiServer = http.createServer((req, res) => {
    req.resume();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: 'test', stop_reason: 'max_tokens',
      content: [{ type: 'text', text: `{"a": ${SECRET_TEXT} in Mosul}` }],
      usage: { input_tokens: 1, output_tokens: 1 }
    }));
  });
  await new Promise((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${aiServer.address().port}`;

  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
    const email = JSON.parse(options.body);
    const json = { 'Content-Type': 'application/json' };
    if (refuse(email)) return new Response(JSON.stringify({ name: 'daily_quota_exceeded', message: 'Too many emails' }), { status: 429, headers: json });
    emails.push(email);
    return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: json });
  };

  const helpers = require('./helpers');
  ({ newClient, SERVER_DIR } = helpers);
  server = await helpers.startServer();
  const model = (name) => require(path.join(SERVER_DIR, 'models', name));
  Mentor = model('Mentor');
  Mentee = model('Mentee');
  ErrorLog = model('ErrorLog');
  ApiUsageLog = model('ApiUsageLog');
  AlertState = model('AlertState');
  ({ logError } = require(path.join(SERVER_DIR, 'utils', 'errorLog')));
});

after(async () => {
  globalThis.fetch = realFetch;
  delete process.env.VERCEL_ENV;
  if (aiServer) await new Promise((resolve) => { aiServer.close(resolve); aiServer.closeAllConnections(); });
  if (server) await server.stop();
});

beforeEach(async () => {
  emails = [];
  refuse = () => false;
  process.env.VERCEL_ENV = 'production';
  process.env.FRONTEND_URL = 'https://live.example.com';
  await Promise.all([Mentor, Mentee, ErrorLog, AlertState].map((m) => m.deleteMany({})));
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash, role: 'superuser' });
  await Mentor.create({ id: 'old-boss', name: 'Old Boss', email: 'old-boss@example.com', passwordHash, role: 'superuser', isActive: false });
  await Mentor.create({ id: 'mentor-a', name: 'Mentor A', email: 'mentor-a@example.com', passwordHash });
  const role = { id: 'r1', title: 'Sergeant', whatIDid: 'x', howIDidIt: 'y', impact: 'z' };
  await Mentee.create({
    id: 'vet-one', name: 'Vet One', email: 'vet-one@example.com', mentorId: 'boss', pin: '123456', roles: [role],
    passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't', generatedNarrative: 'n'
  });
});

async function asBoss() {
  const client = newClient(server.baseUrl);
  const r = await client.request('POST', '/api/mentor/login', { email: 'boss@example.com', password: PASSWORD });
  assert.equal(r.status, 200);
  return client;
}
const fail = (route = 'GET /api/thing', severity) => logError(route, 'GET', new Error(`${SECRET_TEXT} failed`), 'vet-one', severity);
// Moves the last alert and the saved errors back in time, as if the clock had moved on.
const ageAlert = async (ms) => {
  await AlertState.collection.updateMany({}, [{ $set: { lastSentAt: { $subtract: ['$lastSentAt', ms] } } }]);
  await ErrorLog.collection.updateMany({}, [{ $set: { createdAt: { $subtract: ['$createdAt', ms] } } }]);
};

const AI_ENDPOINTS = [
  'analyze-role', 'generate-narrative', 'analyze-psa', 'generate-resume-bullets', 'regenerate-summary',
  'evaluate-job-posting', 'analyze-target-role', 'generate-session-prep', 'analyze-readiness'
];
for (const endpoint of AI_ENDPOINTS) {
  test(`AI: ${endpoint} saves a row when the reply can't be read, without its text`, async () => {
    const client = await asBoss();
    const printed = [];
    const realError = console.error;
    console.error = (...args) => printed.push(require('util').inspect(args));
    let r;
    try {
      r = await client.request('POST', `/api/${endpoint}`, {
        menteeId: 'vet-one', roleId: 'r1', whatIDid: 'x', howIDidIt: 'y', impact: 'z',
        jobPostingText: 'A job', jobTitle: 'A job', companyOrIndustry: 'Any'
      });
    } finally {
      console.error = realError;
    }
    assert.equal(r.status, 500, JSON.stringify(r.data));
    const rows = await ErrorLog.find({}).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].route, `POST /api/${endpoint}`);
    assert.equal(rows[0].menteeId, 'vet-one');
    assert.match(rows[0].errorMessage, /max_tokens/);
    // The parser quotes only the first few characters of the text.
    assert.ok(!JSON.stringify(rows).includes('Led'), 'the saved row carries the reply');
    assert.ok(!printed.join('\n').includes('Led'), 'the console carries the reply');
    assert.equal(emails.length, 1);
  });
}

test('Alert: the first error emails active superusers only, with no veteran ID or error text', async () => {
  await fail('POST /api/analyze-role');
  assert.equal(emails.length, 1);
  assert.deepEqual([].concat(emails[0].to), ['boss@example.com']);
  assert.match(emails[0].text, /POST \/api\/analyze-role/);
  const whole = JSON.stringify(emails[0]);
  assert.ok(!whole.includes('vet-one'));
  assert.ok(!whole.includes(SECRET_TEXT));
});

test('Alert: at most one an hour, and the next one counts what was held back', async () => {
  await fail();
  await fail();
  await fail('PUT /api/other');
  assert.equal(emails.length, 1);
  await ageAlert(59 * MINUTE);
  await fail();
  assert.equal(emails.length, 1);
  await ageAlert(2 * MINUTE);
  await fail();
  assert.equal(emails.length, 2);
  assert.match(emails[1].subject, /4 errors/);
  assert.match(emails[1].text, /PUT \/api\/other/);
});

test('Alert: errors at the same moment send one email', async () => {
  await Promise.all(Array.from({ length: 10 }, () => fail()));
  assert.equal(emails.length, 1);
  assert.equal(await ErrorLog.countDocuments({}), 10);
});

test('Alert: a refused alert is tried again on the next error, and never breaks the request', async () => {
  refuse = () => true;
  await fail();
  assert.equal(emails.length, 0);
  assert.equal(await ErrorLog.countDocuments({}), 1);
  refuse = () => false;
  await fail();
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /2 errors/);
});

test('Alert: the test region says so, and a local computer sends nothing', async () => {
  process.env.VERCEL_ENV = 'preview';
  await fail();
  assert.match(emails[0].subject, /^\[Test region\]/);
  await AlertState.deleteMany({});
  delete process.env.VERCEL_ENV;
  await fail();
  assert.equal(emails.length, 1);
});

test('Test alert: only a superuser can send one, and it uses the real path', async () => {
  const stranger = newClient(server.baseUrl);
  assert.equal((await stranger.request('GET', '/api/mentor/test-alert')).status, 401);
  const mentor = newClient(server.baseUrl);
  await mentor.request('POST', '/api/mentor/login', { email: 'mentor-a@example.com', password: PASSWORD });
  assert.equal((await mentor.request('GET', '/api/mentor/test-alert')).status, 403);
  assert.equal(emails.length, 0);
  const boss = await asBoss();
  assert.equal((await boss.request('GET', '/api/mentor/test-alert')).status, 200);
  assert.equal(await ErrorLog.countDocuments({}), 1);
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, /test-alert/);
});

test('Lockouts: a PIN lock and a login lock are saved but not emailed', async () => {
  const client = newClient(server.baseUrl);
  for (let i = 0; i < 5; i++) await client.request('POST', '/api/mentee/vet-one/verify-pin', { pin: '000000' });
  for (let i = 0; i < 5; i++) await client.request('POST', '/api/mentor/login', { email: 'mentor-a@example.com', password: 'wrong' });
  const rows = await ErrorLog.find({}).sort({ createdAt: 1 }).lean();
  assert.deepEqual(rows.map((r) => [r.severity, r.menteeId]), [['notice', 'vet-one'], ['notice', '']]);
  assert.match(rows[1].errorMessage, /mentor-a/);
  assert.ok(!JSON.stringify(rows).includes('000000'));
  assert.equal(emails.length, 0);
});

test('Password reset: a refused email is saved, and the mentor can ask again right away', async () => {
  const client = newClient(server.baseUrl);
  const ask = () => client.request('POST', '/api/mentor/forgot-password', { email: 'mentor-a@example.com' });
  refuse = (email) => /Reset your/.test(email.subject);
  const first = await ask();
  assert.equal(first.status, 200);
  assert.equal(await ErrorLog.countDocuments({ route: 'POST /api/mentor/forgot-password' }), 1);
  refuse = () => false;
  emails = [];
  const second = await ask();
  assert.deepEqual(second.data, first.data);
  assert.equal(emails.filter((e) => /Reset your/.test(e.subject)).length, 1);
  // A reset that did go out still starts the one-hour wait.
  await ask();
  assert.equal(emails.filter((e) => /Reset your/.test(e.subject)).length, 1);
});

test('Retention: errors expire after 90 days and AI usage after 400', async () => {
  for (const [Model, days] of [[ErrorLog, 90], [ApiUsageLog, 400]]) {
    await Model.init();
    const expiry = (await Model.collection.indexes()).find((i) => i.expireAfterSeconds !== undefined);
    assert.ok(expiry, `${Model.modelName} has no expiry index`);
    assert.deepEqual(expiry.key, { createdAt: 1 });
    assert.equal(expiry.expireAfterSeconds, (days * DAY) / 1000);
  }
});

test('Unhandled errors: server faults are saved without the full address; refused requests are not', async () => {
  const express = require('express');
  const cors = require('cors');
  const { errorHandler } = require(path.join(SERVER_DIR, 'utils', 'errorHandler'));
  const { corsOptionsDelegate } = require(path.join(SERVER_DIR, 'utils', 'corsOptions'));
  const app = express();
  app.use(cors(corsOptionsDelegate));
  app.use(express.json());
  app.post('/api/check-in/:token', () => { throw new Error('unexpected'); });
  app.use(errorHandler);
  const s = await new Promise((resolve) => { const l = app.listen(0, () => resolve(l)); });
  const url = `http://127.0.0.1:${s.address().port}/api/check-in/private-token`;
  const post = (body, headers = {}) => realFetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } });
  const printed = [];
  const real = { error: console.error, warn: console.warn };
  console.error = console.warn = (...args) => printed.push(require('util').inspect(args));
  try {
    // A body that isn't valid JSON, and a page on another site.
    assert.equal((await post(`{"a": ${SECRET_TEXT}}`)).status, 500);
    assert.equal((await post('{}', { Origin: 'https://evil.example' })).status, 500);
    assert.equal(await ErrorLog.countDocuments({}), 0);
    assert.ok(!printed.join('\n').includes('Led'), 'the console carries the request body');

    const r = await post('{}');
    assert.equal(r.status, 500);
    assert.deepEqual(await r.json(), { error: 'Internal server error' });
  } finally {
    Object.assign(console, real);
    s.close();
  }
  const rows = await ErrorLog.find({}).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].route, 'POST /api/check-in (unhandled)');
  assert.ok(!JSON.stringify(rows).includes('private-token'));
  assert.equal(emails.length, 1);
});
