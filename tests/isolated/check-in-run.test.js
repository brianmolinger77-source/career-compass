// Isolated tests for the daily check-in run (THE-188 stage 2): the weekly
// email to each veteran and the Monday summary to their mentor.
// Emails are caught on their way out, so nothing is sent. Rules under test:
//   - a missing or wrong secret is refused, and so is everything if none is set
//   - a veteran with the switch off gets nothing
//   - first email after 7 days, then weekly, and none after week 6
//   - a missed day catches up, and a run that starts earlier in its hour than
//     the week before still counts as a week
//   - runs at the same moment send one email
//   - a refused email is tried again, and doesn't stop the other veterans
//   - an opt-out through the emailed link stops the emails
//   - one summary per mentor per week, with their own veterans only
//   - the test-region time shift does nothing in production
//   - every run leaves one log line saying how it ended, with no names in it

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { startServer, newClient, SERVER_DIR } = require('./helpers');
const { nextStep } = require(path.join(SERVER_DIR, 'utils', 'checkInEmails'));

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const SITE = 'https://live.example.com';
const SECRET = 'isolated-cron-secret';
const START = new Date('2027-02-02T13:30:00Z'); // a Tuesday
const at = (days, minutes = 0) => new Date(START.getTime() + days * DAY + minutes * MINUTE);

const realFetch = globalThis.fetch;
let server;
let Mentor, Mentee, CheckInPlan, CheckInForm, CheckInSummary, ErrorLog, runCheckIns;
let emails = [];
let refuse = () => false;

before(async () => {
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
    const email = JSON.parse(options.body);
    const json = { 'Content-Type': 'application/json' };
    if (refuse(email)) return new Response(JSON.stringify({ name: 'daily_quota_exceeded', message: 'Too many emails' }), { status: 429, headers: json });
    emails.push(email);
    return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: json });
  };
  server = await startServer();
  const model = (name) => require(path.join(SERVER_DIR, 'models', name));
  Mentor = model('Mentor');
  Mentee = model('Mentee');
  ErrorLog = model('ErrorLog');
  ({ CheckInPlan, CheckInForm, CheckInSummary } = model('CheckIn'));
  ({ runCheckIns } = require(path.join(SERVER_DIR, 'utils', 'checkInRun')));
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await server.stop();
});

beforeEach(async () => {
  emails = [];
  refuse = () => false;
  process.env.CRON_SECRET = SECRET;
  process.env.FRONTEND_URL = SITE;
  delete process.env.VERCEL_ENV;
  await Promise.all([Mentor, Mentee, CheckInPlan, CheckInForm, CheckInSummary, ErrorLog].map((m) => m.deleteMany({})));
  await Mentor.create({ id: 'mentor-a', name: 'Mentor A', email: 'mentor-a@example.com', passwordHash: 'x' });
  await Mentor.create({ id: 'mentor-b', name: 'Mentor B', email: 'mentor-b@example.com', passwordHash: 'x' });
});

async function veteran(id, { active = true, mentorId = 'mentor-a', email = `${id}@example.com`, updatedAt = START } = {}) {
  await Mentee.create({ id, name: id, email, mentorId, pin: '123456', mentorNotes: 'PRIVATE NOTE', createdAt: START, updatedAt });
  await CheckInPlan.create({ menteeId: id, active, startedAt: START });
}
const to = (id) => emails.filter((e) => [].concat(e.to).includes(`${id}@example.com`));
const plan = (id) => CheckInPlan.findOne({ menteeId: id }).lean();
// Each run gets its own millisecond, as real runs would. Losing the race is
// normal, so it must not be reported as a failure.
async function tenRunsAt(time) {
  const runs = await Promise.all(Array.from({ length: 10 }, (_, i) => runCheckIns(new Date(time.getTime() + i))));
  assert.equal(runs.reduce((total, r) => total + r.failed, 0), 0);
}
const tokenIn = (email) => email.text.match(/\/check-in\/([0-9a-f]{64})/)[1];

// ── The route ────────────────────────────────────────────────────────────────

test('A missing or wrong secret is refused, and so is everything when none is set', async () => {
  await veteran('vet');
  await CheckInPlan.updateOne({ menteeId: 'vet' }, { $set: { startedAt: new Date(Date.now() - 8 * DAY) } });
  const call = (authorization) => realFetch(`${server.baseUrl}/api/cron/check-ins`, { headers: authorization ? { authorization } : {} });

  for (const header of [undefined, 'Bearer wrong', SECRET, 'Bearer ']) assert.equal((await call(header)).status, 401);
  delete process.env.CRON_SECRET;
  for (const header of [undefined, 'Bearer undefined', 'Bearer ', `Bearer ${SECRET}`]) assert.equal((await call(header)).status, 401);
  assert.equal(emails.length, 0);

  process.env.CRON_SECRET = SECRET;
  const ok = await call(`Bearer ${SECRET}`);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).sent, 1);
  assert.equal(to('vet').length, 1);
});

test('Every run leaves one log line saying how it ended', async (t) => {
  await veteran('vet');
  await CheckInPlan.updateOne({ menteeId: 'vet' }, { $set: { startedAt: new Date(Date.now() - 8 * DAY) } });
  const lines = [];
  for (const method of ['log', 'warn']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')));
  const call = async (authorization) => {
    lines.length = 0;
    await realFetch(`${server.baseUrl}/api/cron/check-ins`, { headers: { authorization } });
    return lines.filter((line) => line.startsWith('Check-in run'));
  };

  const [sent] = await call(`Bearer ${SECRET}`);
  assert.match(sent, /^Check-in run finished: \{"sent":1,"finished":0,"summaries":\d,"failed":0\}$/);
  // A day with nothing to send must still leave a line.
  assert.deepEqual(await call(`Bearer ${SECRET}`), ['Check-in run finished: {"sent":0,"finished":0,"summaries":0,"failed":0}']);
  assert.deepEqual(await call('Bearer wrong'), ['Check-in run refused: the secret did not match']);
  delete process.env.CRON_SECRET;
  assert.deepEqual(await call(`Bearer ${SECRET}`), ['Check-in run refused: CRON_SECRET is not set']);
});

test('The time shift works in the test region and does nothing in production', async () => {
  await veteran('vet');
  await CheckInPlan.updateOne({ menteeId: 'vet' }, { $set: { startedAt: new Date() } });
  const call = () => realFetch(`${server.baseUrl}/api/cron/check-ins?daysAhead=7`, { headers: { authorization: `Bearer ${SECRET}` } });
  process.env.VERCEL_ENV = 'production';
  await call();
  assert.equal(to('vet').length, 0);
  process.env.VERCEL_ENV = 'preview';
  process.env.VERCEL_BRANCH_URL = 'preview.example.app';
  await call();
  delete process.env.VERCEL_BRANCH_URL;
  assert.equal(to('vet').length, 1);
  assert.match(to('vet')[0].text, /https:\/\/preview\.example\.app\/check-in\//);
});

// ── The weekly email ─────────────────────────────────────────────────────────

test('A veteran with the switch off gets nothing', async () => {
  await veteran('off', { active: false });
  await veteran('on');
  await runCheckIns(at(7));
  assert.equal(to('off').length, 0);
  assert.equal(to('on').length, 1);
});

test('Six emails, a week apart, and none after that', async () => {
  await veteran('vet');
  for (let d = 0; d <= 70; d++) await runCheckIns(at(d));
  assert.deepEqual(to('vet').map((e) => e.subject), [
    'Career Compass: week 1 check-in', 'Career Compass: week 2 check-in', 'Career Compass: week 3 check-in',
    'Career Compass: week 4 check-in', 'Career Compass: week 5 check-in', 'Career Compass: your last check-in'
  ]);
  const forms = await CheckInForm.find({ menteeId: 'vet' }).sort({ week: 1 }).lean();
  assert.deepEqual(forms.map((f) => (f.createdAt - START) / DAY), [7, 14, 21, 28, 35, 42]);
  const p = await plan('vet');
  assert.deepEqual([p.active, p.stoppedBy, p.weeksSent], [false, 'finished', 6]);
});

test('A missed day catches up, and an earlier start in the hour still counts as a week', async () => {
  await veteran('vet');
  await runCheckIns(at(6));
  assert.equal(to('vet').length, 0);
  await runCheckIns(at(9)); // days 7 and 8 were missed
  assert.equal(to('vet').length, 1);
  await runCheckIns(at(15));
  assert.equal(to('vet').length, 1);
  await runCheckIns(at(16, -29));
  assert.equal(to('vet').length, 2);
});

test('Ten runs at the same moment send one email', async () => {
  await veteran('vet');
  await tenRunsAt(at(7));
  assert.equal(to('vet').length, 1);
  assert.equal(await CheckInForm.countDocuments({ menteeId: 'vet' }), 1);
  assert.equal((await plan('vet')).weeksSent, 1);
});

test('A refused email is tried again, and does not stop the others', async () => {
  await veteran('first');
  await veteran('second');
  refuse = (email) => [].concat(email.to).includes('first@example.com');
  const counts = await runCheckIns(at(7));
  assert.deepEqual([counts.sent, counts.failed], [1, 1]);
  assert.equal(to('second').length, 1);
  assert.equal((await plan('first')).weeksSent, 0);
  assert.equal(await CheckInForm.countDocuments({ menteeId: 'first' }), 0);
  assert.equal(await ErrorLog.countDocuments({ menteeId: 'first' }), 1);

  refuse = () => false;
  await runCheckIns(at(8));
  assert.equal(to('first')[0].subject, 'Career Compass: week 1 check-in');
  assert.equal(to('second').length, 1);
});

test('No email address: logged, and the week is not used up', async () => {
  await veteran('vet', { email: '' });
  assert.equal((await runCheckIns(at(7))).failed, 1);
  assert.equal((await plan('vet')).weeksSent, 0);
});

test('The emailed link opens the form, and its stop button ends the emails', async () => {
  await veteran('vet');
  await CheckInPlan.updateOne({ menteeId: 'vet' }, { $set: { startedAt: new Date(Date.now() - 7 * DAY) } });
  await runCheckIns(new Date());
  const [email] = to('vet');
  assert.ok(email.text.includes(`${SITE}/mentee/vet`));
  assert.equal(email.reply_to, 'mentor-a@example.com');
  assert.ok(!email.text.includes('123456') && !email.text.includes('PRIVATE NOTE'));

  const visitor = newClient(server.baseUrl);
  const token = tokenIn(email);
  assert.equal((await visitor.request('GET', `/api/check-in/${token}`)).data.week, 1);
  assert.equal((await visitor.request('POST', `/api/check-in/${token}/stop`)).status, 200);
  await runCheckIns(new Date(Date.now() + 8 * DAY));
  assert.equal(to('vet').length, 1);
});

test('The next step names what is missing, in the order the tabs open', () => {
  const role = { whatIDid: 'a', howIDidIt: 'b', impact: 'c' };
  const story = { roles: [role], generatedNarrative: 's' };
  const psa = { ...story, passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't' };
  assert.match(nextStep({}), /Add your first role/);
  assert.match(nextStep({ roles: [role, { ...role, howIDidIt: ' ', impact: '' }] }), /Finish How I Did It and Impact on a role/);
  assert.match(nextStep({ roles: [role] }), /Create your story/);
  assert.match(nextStep({ ...story, strengths: 's' }), /Fill in your Passions, Aspirations and Table Stakes/);
  assert.match(nextStep(psa), /Compare yourself with a job/);
  assert.match(nextStep({ ...psa, targetRoles: [{}] }), /Read your story again/);
});

// ── The Monday summary ───────────────────────────────────────────────────────

test('One summary a week per mentor, with answers word for word and only their own veterans', async () => {
  await veteran('mover', { updatedAt: at(12) });
  await veteran('staller');
  await veteran('other-vet', { mentorId: 'mentor-b' });
  for (let d = 0; d <= 12; d++) {
    await runCheckIns(at(d));
    if (d === 8) {
      await CheckInForm.updateOne({ menteeId: 'mover' }, { $set: { submittedAt: at(8), answers: [{ question: 'Where did you get stuck?', answer: 'The "Impact" box,\nhonestly.' }, { question: 'Q2', answer: '' }] } });
    }
  }
  await runCheckIns(at(13)); // Monday, February 15
  // Mondays in this stretch: February 8 (day 6) and February 15 (day 13).
  const mine = to('mentor-a');
  assert.equal(mine.length, 2);
  const { subject, text } = mine[1];
  assert.equal(subject, 'Career Compass weekly summary: 1 of 2 answered');
  assert.ok(text.includes('1 of 2 moved'));
  assert.ok(text.includes('mover\nMoved: their record last changed Feb 14.'));
  assert.ok(text.includes('staller\nStalled: no change to their record since Feb 2.'));
  assert.ok(text.includes('Week 1 answers') && text.includes('The "Impact" box,\n  honestly.') && text.includes('(no answer)'));
  assert.ok(!text.includes('other-vet') && !text.includes('PRIVATE NOTE') && !text.includes('123456'));
  assert.ok(to('mentor-b')[1].text.includes('other-vet') && !to('mentor-b')[1].text.includes('mover'));
});

test('A missed Monday goes out the next day, and only once', async () => {
  await veteran('vet');
  for (const d of [1, 2, 3, 4, 5]) await runCheckIns(at(d));
  assert.equal(to('mentor-a').length, 0);
  await runCheckIns(at(7)); // Tuesday. Monday, day 6, was missed.
  await runCheckIns(at(8));
  assert.equal(to('mentor-a').length, 1);
});

test('Ten runs on a Monday send one summary, and a refused one is tried again', async () => {
  await veteran('vet');
  refuse = () => true;
  await runCheckIns(at(6));
  refuse = () => false;
  await tenRunsAt(at(6, 10));
  assert.equal(to('mentor-a').length, 1);
  await tenRunsAt(at(13));
  assert.equal(to('mentor-a').length, 2);
});

test('No summary when nobody has check-ins on', async () => {
  await veteran('vet', { active: false });
  for (let d = 0; d <= 14; d++) await runCheckIns(at(d));
  assert.equal(emails.length, 0);
});
