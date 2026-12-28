// Isolated tests for the check on AI-written resume summaries (THE-165).
// A local stand-in for the AI service returns bad summaries on purpose. Rules
// under test:
//   - a summary with a length of time the veteran didn't write, the veteran's
//     name, or he/she wording is never saved
//   - the AI gets one more try, and that try counts toward the daily limit
//   - if both tries fail, the bullets are still saved and the old summary stays

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');

const { startServer, newClient, SERVER_DIR } = require('./helpers');
const { summaryProblems } = require(path.join(SERVER_DIR, 'utils', 'summaryCheck'));

const PASSWORD = 'right-password';
const GOOD = 'An operations leader who keeps crews safe. Cut injuries from 9 to 2. Known for training new leads.';
const BAD = 'An operations leader with nearly two decades of experience. Cut injuries from 9 to 2. Known for training new leads.';

let aiServer, server, boss, Mentee, ErrorLog, cap;
let replies = [];
let sent = [];

before(async () => {
  aiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const { system, messages } = JSON.parse(body);
      sent.push({ system, message: messages[0].content });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify({ bullets: { r1: ['new bullet'] }, summary: replies.shift() }) }],
        usage: { input_tokens: 1, output_tokens: 1 }
      }));
    });
  });
  await new Promise((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${aiServer.address().port}`;

  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  ErrorLog = require(path.join(SERVER_DIR, 'models', 'ErrorLog'));
  cap = require(path.join(SERVER_DIR, 'utils', 'aiCap'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash: await bcrypt.hash(PASSWORD, 4), role: 'superuser' });
  boss = newClient(server.baseUrl);
  assert.equal((await boss.request('POST', '/api/mentor/login', { email: 'boss@example.com', password: PASSWORD })).status, 200);
});

after(async () => {
  if (aiServer) await new Promise((resolve) => { aiServer.close(resolve); aiServer.closeAllConnections(); });
  if (server) await server.stop();
});

beforeEach(async () => {
  sent = [];
  await Promise.all([Mentee.deleteMany({}), ErrorLog.deleteMany({}), require(path.join(SERVER_DIR, 'models', 'AiCount')).deleteMany({})]);
  await Mentee.create({
    id: 'vet', name: 'Zebulon Quillfeather', strengths: 'training new leads',
    generatedNarrative: 'STORY-MARK', themes: ['THEME-MARK'],
    resumeSummary: 'old summary', resumeBullets: { r1: ['old bullet'] },
    roles: [{ id: 'r1', title: 'Lead', organization: 'Warehouse', whatIDid: 'ran a crew', howIDidIt: 'y', impact: 'injuries went from 9 to 2' }]
  });
});

const saved = () => Mentee.findOne({ id: 'vet' }).lean();
const ask = (endpoint) => boss.request('POST', `/api/${endpoint}`, { menteeId: 'vet' });

const vet = { name: 'Rose Waters', ownText: 'Led a 12-month rebuild at Waters Supply. I have 16 years in the Army.' };
const CAUGHT = [
  ['Brings nearly two decades of experience.', 'length of time'],
  ['Has a 20-year record of safe work.', 'length of time'],
  ['Offers fifteen years in warehouses.', 'length of time'],
  ['Offers 10+ years in warehouses.', 'length of time'],
  ['Brings several years in warehouses.', 'length of time'],
  ['Brings years of experience.', 'length of time'],
  ['Spent 6 years leading crews.', 'length of time'],
  ['Rose is an operations leader.', 'name'],
  ['Rose’s crews set the standard.', 'name'],
  ['A leader who trained his crew.', 'gender'],
  ['She trained the crew.', 'gender']
];
for (const [summary, problem] of CAUGHT) {
  test(`caught (${problem}): ${summary}`, () => assert.deepEqual(summaryProblems(summary, vet), [problem]));
}

for (const summary of [
  GOOD,
  'Led a twelve-month rebuild at Waters Supply.',
  'Brings sixteen years of Army service.',
  'Sales rose 14% a year. Trained five new leads per year.',
  'The crew met every deadline, and others followed the method.'
]) {
  test(`allowed: ${summary}`, () => assert.deepEqual(summaryProblems(summary, vet), []));
}

test('regenerate-summary: a bad summary is asked for again, and the good one is saved', async () => {
  replies = [BAD, GOOD];
  const res = await ask('regenerate-summary');
  assert.equal(res.status, 200);
  assert.equal(res.data.resumeSummary, GOOD);
  assert.equal((await saved()).resumeSummary, GOOD);
  assert.equal(sent.length, 2);
});

test('regenerate-summary: two bad summaries leave the old one in place', async () => {
  replies = [BAD, BAD];
  assert.equal((await ask('regenerate-summary')).status, 500);
  assert.equal((await saved()).resumeSummary, 'old summary');
  assert.equal(sent.length, 2, 'the AI should get exactly two tries');
  const logged = await ErrorLog.findOne({ severity: 'notice' }).lean();
  assert.match(logged.errorMessage, /length of time/);
  assert.doesNotMatch(logged.errorMessage, /decades|operations/, 'the log must not quote the summary');
});

test('regenerate-summary: the AI gets only what the veteran typed', async () => {
  replies = [GOOD];
  await ask('regenerate-summary');
  assert.doesNotMatch(sent[0].message, /STORY-MARK|THEME-MARK/);
});

test('resume bullets: a bad summary is replaced by a second try', async () => {
  replies = [BAD, GOOD];
  const res = await ask('generate-resume-bullets');
  assert.equal(res.data.summaryFailed, false);
  const now = await saved();
  assert.equal(now.resumeSummary, GOOD);
  assert.deepEqual(now.resumeBullets.r1, ['new bullet']);
});

test('resume bullets: two bad summaries keep the old one, and the bullets are saved', async () => {
  replies = [BAD, BAD];
  const res = await ask('generate-resume-bullets');
  assert.equal(res.status, 200);
  assert.equal(res.data.summaryFailed, true);
  const now = await saved();
  assert.equal(now.resumeSummary, 'old summary');
  assert.deepEqual(now.resumeBullets.r1, ['new bullet']);
});

test('resume bullets: at the daily limit there is no second try, and the bullets are saved', async () => {
  replies = [BAD, GOOD];
  const AiCount = require(path.join(SERVER_DIR, 'models', 'AiCount'));
  const key = `${cap.easternDay(new Date())}:veteran:vet`;
  await AiCount.create({ _id: key, count: cap.DAILY_CAPS.veteran - 1, createdAt: new Date() });
  const res = await ask('generate-resume-bullets');
  assert.equal(res.status, 200);
  assert.equal(res.data.summaryFailed, true);
  assert.equal(sent.length, 1);
  const now = await saved();
  assert.equal(now.resumeSummary, 'old summary');
  assert.deepEqual(now.resumeBullets.r1, ['new bullet']);
});
