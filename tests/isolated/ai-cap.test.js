// Isolated tests for the limits on AI requests (THE-36).
// A local stand-in answers for the AI service, and emails are caught on their
// way out, so nothing leaves the machine. Rules under test:
//   - every AI endpoint counts, and none can be called past the limit
//   - a request over the limit never reaches the AI, even when many arrive at once
//   - one veteran at the limit doesn't stop another; the whole-app limit does
//   - requests that fail still count
//   - the count starts over at midnight Eastern
//   - a request with far too much text is refused, and doesn't count
//   - only the first refusal of the day is saved and emailed
//   - the browser shows the limit message and doesn't retry (last tests)

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');

const PASSWORD = 'right-password';
const DAILY = "You've reached today's limit for AI feedback. Your work is saved, and you can keep writing. AI feedback will be back tomorrow.";
const VETERAN_CAP = 50;
const APP_CAP = 150;

const realFetch = globalThis.fetch;
let aiServer, server, newClient, SERVER_DIR;
let Mentor, Mentee, ErrorLog, AlertState, AiCount, cap;
let aiCalls = 0;
let aiFails = false;
let emails = [];

before(async () => {
  aiServer = http.createServer((req, res) => {
    aiCalls += 1;
    req.resume();
    res.setHeader('Content-Type', 'application/json');
    if (aiFails) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }));
    }
    res.end(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn',
      content: [{ type: 'text', text: '{"priorityAction": "ok"}' }],
      usage: { input_tokens: 1, output_tokens: 1 }
    }));
  });
  await new Promise((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${aiServer.address().port}`;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
    emails.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const helpers = require('./helpers');
  ({ newClient, SERVER_DIR } = helpers);
  server = await helpers.startServer();
  const model = (name) => require(path.join(SERVER_DIR, 'models', name));
  Mentor = model('Mentor');
  Mentee = model('Mentee');
  ErrorLog = model('ErrorLog');
  AlertState = model('AlertState');
  AiCount = model('AiCount');
  cap = require(path.join(SERVER_DIR, 'utils', 'aiCap'));
});

after(async () => {
  globalThis.fetch = realFetch;
  delete process.env.VERCEL_ENV;
  if (aiServer) await new Promise((resolve) => { aiServer.close(resolve); aiServer.closeAllConnections(); });
  if (server) await server.stop();
});

beforeEach(async () => {
  aiCalls = 0;
  aiFails = false;
  emails = [];
  process.env.VERCEL_ENV = 'production';
  process.env.FRONTEND_URL = 'https://live.example.com';
  await Promise.all([Mentor, Mentee, ErrorLog, AlertState, AiCount].map((m) => m.deleteMany({})));
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash: await bcrypt.hash(PASSWORD, 4), role: 'superuser' });
  const role = (id) => ({ id, title: 'Sergeant', whatIDid: 'x', howIDidIt: 'y', impact: 'z' });
  const target = (id) => ({ id, jobTitle: id, aligns: [], differences: [], unknowns: [], conflicts: [] });
  for (const id of ['vet-one', 'vet-two', 'app']) {
    await Mentee.create({
      id, name: id, email: `${id}@example.com`, mentorId: 'boss', pin: '123456', roles: [role('r1'), role('r2')],
      passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't', generatedNarrative: 'n',
      targetRoles: [target('t1'), target('t2')]
    });
  }
});

async function asBoss() {
  const client = newClient(server.baseUrl);
  assert.equal((await client.request('POST', '/api/mentor/login', { email: 'boss@example.com', password: PASSWORD })).status, 200);
  return client;
}
const ask = (client, menteeId = 'vet-one', endpoint = 'analyze-role', extra = {}) => client.request('POST', `/api/${endpoint}`, {
  menteeId, roleId: 'r1', whatIDid: 'x', howIDidIt: 'y', impact: 'z',
  jobPostingText: 'A job', jobTitle: 'A job', companyOrIndustry: 'Any', ...extra
});
const today = () => cap.easternDay(new Date());
const setCount = (key, count) => AiCount.updateOne({ _id: `${today()}:${key}` }, { $set: { count, createdAt: new Date() } }, { upsert: true });
const countOf = async (key) => (await AiCount.findById(`${today()}:${key}`).lean())?.count || 0;

const AI_ENDPOINTS = [
  'analyze-role', 'generate-narrative', 'analyze-psa', 'generate-resume-bullets', 'regenerate-summary',
  'evaluate-job-posting', 'analyze-target-role', 'generate-target-role-pattern', 'generate-session-prep', 'analyze-readiness'
];

test('Every endpoint in ai.js is in this test', () => {
  const source = fs.readFileSync(path.join(SERVER_DIR, 'routes', 'ai.js'), 'utf8');
  const found = [...source.matchAll(/router\.post\('\/([\w-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(found.sort(), [...AI_ENDPOINTS].sort());
});

for (const endpoint of AI_ENDPOINTS) {
  test(`${endpoint}: counts, takes the last place, then refuses without calling the AI`, async () => {
    const client = await asBoss();
    await setCount('veteran:vet-one', VETERAN_CAP - 1);
    await ask(client, 'vet-one', endpoint);
    assert.equal(aiCalls, 1, 'the last allowed request should reach the AI');
    assert.equal(await countOf('app'), 1);
    const r = await ask(client, 'vet-one', endpoint);
    assert.equal(r.status, 429, JSON.stringify(r.data));
    assert.deepEqual(r.data, { error: DAILY, limit: 'daily' });
    assert.equal(aiCalls, 1, 'a refused request reached the AI');
  });
}

test('Many requests at the same moment never pass the limit', async () => {
  const client = await asBoss();
  await setCount('veteran:vet-one', VETERAN_CAP - 5);
  const all = await Promise.all(Array.from({ length: 20 }, () => ask(client, 'vet-one', 'generate-session-prep')));
  assert.equal(aiCalls, 5);
  assert.equal(all.filter((r) => r.status === 429).length, 15);
});

test('The first requests of the day, all at once, are each counted', async () => {
  await Promise.all(Array.from({ length: 20 }, () => cap.claimAiRequest('vet-one', { system: 's', messages: [] })));
  assert.equal(await countOf('veteran:vet-one'), 20);
  assert.equal(await countOf('app'), 20);
});

test('One veteran at the limit does not stop another, or use up the whole app', async () => {
  const client = await asBoss();
  await setCount('veteran:vet-one', VETERAN_CAP);
  assert.equal((await ask(client, 'vet-one')).status, 429);
  assert.equal(await countOf('app'), 0);
  assert.equal((await ask(client, 'vet-two')).status, 200);
  // A veteran whose ID is "app" has a count of their own.
  assert.equal((await ask(client, 'app')).status, 200);
  assert.equal(await countOf('app'), 2);
});

test('The whole-app limit stops everyone', async () => {
  const client = await asBoss();
  await setCount('app', APP_CAP - 1);
  assert.equal((await ask(client, 'vet-one')).status, 200);
  assert.equal((await ask(client, 'vet-two')).status, 429);
  assert.equal(aiCalls, 1);
});

test('Requests that fail at the AI service still count', async () => {
  const client = await asBoss();
  aiFails = true;
  assert.equal((await ask(client)).status, 500);
  assert.equal(await countOf('veteran:vet-one'), 1);
});

test('A request that is not allowed is not counted', async () => {
  const stranger = newClient(server.baseUrl);
  assert.equal((await ask(stranger)).status, 401);
  assert.equal(await AiCount.countDocuments({}), 0);
});

test('Far too much text is refused, is not counted, and is not an error', async () => {
  const client = await asBoss();
  // Under the server's own 100 KB limit on what a browser can send.
  const r = await ask(client, 'vet-one', 'evaluate-job-posting', { jobPostingText: 'x'.repeat(98000) });
  assert.equal(r.status, 413, JSON.stringify(r.data));
  assert.equal(r.data.limit, 'size');
  assert.equal(aiCalls, 0);
  assert.equal(await AiCount.countDocuments({}), 0);
  assert.equal(await ErrorLog.countDocuments({}), 0);
});

test('Only the first refusal of the day is saved and emailed, with no veteran ID in the email', async () => {
  const client = await asBoss();
  await setCount('veteran:vet-one', VETERAN_CAP);
  await ask(client);
  await ask(client);
  const rows = await ErrorLog.find({}).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].menteeId, 'vet-one');
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, /Daily AI limit reached for one veteran/);
  assert.ok(!JSON.stringify(emails[0]).includes('vet-one'));
});

test('The day changes at midnight Eastern, in winter and summer', () => {
  assert.equal(cap.easternDay(new Date('2026-12-27T04:59:00Z')), '2026-12-26');
  assert.equal(cap.easternDay(new Date('2026-12-27T05:00:00Z')), '2026-12-27');
  assert.equal(cap.easternDay(new Date('2027-07-02T03:59:00Z')), '2027-07-01');
  assert.equal(cap.easternDay(new Date('2027-07-02T04:00:00Z')), '2027-07-02');
});

test("Yesterday's count does not carry over", async () => {
  const client = await asBoss();
  const yesterday = cap.easternDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
  await AiCount.create({ _id: `${yesterday}:veteran:vet-one`, count: 999, createdAt: new Date() });
  assert.equal((await ask(client)).status, 200);
});

test('The test region has higher limits, and a local computer has the live ones', async () => {
  const client = await asBoss();
  await setCount('veteran:vet-one', VETERAN_CAP);
  process.env.VERCEL_ENV = 'preview';
  assert.equal((await ask(client)).status, 200);
  await setCount('veteran:vet-one', cap.TEST_REGION_CAPS.veteran);
  assert.equal((await ask(client)).status, 429);
  delete process.env.VERCEL_ENV;
  await setCount('veteran:vet-one', VETERAN_CAP);
  assert.equal((await ask(client)).status, 429);
});

test('Old counts expire', async () => {
  await AiCount.init();
  const expiry = (await AiCount.collection.indexes()).find((i) => i.expireAfterSeconds !== undefined);
  assert.deepEqual(expiry?.key, { createdAt: 1 });
});
