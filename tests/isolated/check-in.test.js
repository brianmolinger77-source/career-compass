// Isolated tests for the weekly check-in, stage 1 (THE-188): the switch, the
// form and the saved answers. Runs the real route code against an in-memory
// database. Rules under test:
//   - check-ins are off until a mentor turns them on
//   - only the owning mentor (or the superuser) can switch them or read answers
//   - opening a form link changes nothing
//   - a link takes one set of answers, then refuses
//   - a made-up or expired link is refused
//   - the form returns questions only, never anything about the veteran
//   - a veteran who opts out stays out, even if a mentor tries to switch it on
//   - check-in data never appears on, and can't be changed through, the mentee record

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcrypt');
const { startServer, newClient, SERVER_DIR } = require('./helpers');

const DAY = 24 * 60 * 60 * 1000;
const ANSWERS = ['Added a role', 'The impact box', ''];

let server;
let Mentee;
let CheckInPlan;
let CheckInForm;
let issueForm;
let owner;
let other;
let superuser;
let anyone;

before(async () => {
  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  ({ CheckInPlan, CheckInForm } = require(path.join(SERVER_DIR, 'models', 'CheckIn')));
  ({ issueForm } = require(path.join(SERVER_DIR, 'utils', 'checkIns')));
  await Promise.all([CheckInPlan.init(), CheckInForm.init()]);

  const passwordHash = await bcrypt.hash('a-password', 4);
  const clients = {};
  for (const [id, role] of [['owner', 'mentor'], ['other', 'mentor'], ['boss', 'superuser']]) {
    const email = `${id}@example.com`;
    await Mentor.create({ id, name: id, email, passwordHash, role });
    clients[id] = newClient(server.baseUrl);
    const r = await clients[id].request('POST', '/api/mentor/login', { email, password: 'a-password' });
    assert.equal(r.status, 200);
  }
  owner = clients.owner;
  other = clients.other;
  superuser = clients.boss;
  anyone = newClient(server.baseUrl);
});

after(async () => {
  if (server) await server.stop();
});

function makeMentee(id, fields = {}) {
  return Mentee.create({ id, name: `Name ${id}`, email: `${id}@example.com`, pin: '123456', mentorId: 'owner', ...fields });
}

const setSwitch = (client, id, active) => client.request('PUT', `/api/mentor/mentee/${id}/check-ins`, { active });
const send = (token, answers) => anyone.request('POST', `/api/check-in/${token}`, { answers });

test('Check-ins are off until a mentor turns them on, and can be turned off again', async () => {
  await makeMentee('switch');
  assert.equal((await owner.request('GET', '/api/mentor/check-ins')).data.switch, undefined);
  assert.equal(await CheckInPlan.countDocuments({ menteeId: 'switch' }), 0);

  assert.equal((await setSwitch(owner, 'switch', true)).status, 200);
  assert.equal((await owner.request('GET', '/api/mentor/check-ins')).data.switch.active, true);

  assert.equal((await setSwitch(owner, 'switch', false)).status, 200);
  const off = (await owner.request('GET', '/api/mentor/check-ins')).data.switch;
  assert.equal(off.active, false);
  assert.equal(off.stoppedBy, 'mentor');
  assert.equal((await setSwitch(owner, 'switch', true)).status, 200, 'a mentor can undo their own stop');
});

test('The switch needs true or false, a real mentee, and an email address', async () => {
  await makeMentee('no-email', { email: '' });
  assert.equal((await setSwitch(owner, 'no-email', 'yes')).status, 400);
  assert.equal((await setSwitch(owner, 'no-email', true)).status, 400);
  assert.equal(await CheckInPlan.countDocuments({ menteeId: 'no-email' }), 0);
  assert.equal((await setSwitch(owner, 'does-not-exist', true)).status, 404);
});

test('No session: the switch and the answers are refused', async () => {
  await makeMentee('no-session');
  assert.equal((await setSwitch(anyone, 'no-session', true)).status, 401);
  assert.equal((await anyone.request('GET', '/api/mentor/check-ins')).status, 401);
});

test('Another mentor cannot switch check-ins', async () => {
  await makeMentee('not-yours');
  assert.equal((await setSwitch(other, 'not-yours', true)).status, 403);
  assert.equal(await CheckInPlan.countDocuments({ menteeId: 'not-yours' }), 0);
});

test('Another mentor cannot read answers; the owner and the superuser can', async () => {
  await makeMentee('private-answers');
  const token = await issueForm('private-answers', 1);
  assert.equal((await send(token, ANSWERS)).status, 200);

  const theirs = (await other.request('GET', '/api/mentor/check-ins')).data;
  assert.equal(theirs['private-answers'], undefined);
  for (const client of [owner, superuser]) {
    const { responses } = (await client.request('GET', '/api/mentor/check-ins')).data['private-answers'];
    assert.equal(responses.length, 1);
    assert.equal(responses[0].week, 1);
    assert.deepEqual(responses[0].answers.map((a) => a.answer), ANSWERS);
  }
});

test('The form returns the questions and nothing about the veteran', async () => {
  await makeMentee('form-content');
  const r = await anyone.request('GET', `/api/check-in/${await issueForm('form-content', 1)}`);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data).sort(), ['maxLength', 'questions', 'week']);
  assert.equal(r.data.questions.length, 3);
  assert.ok(!JSON.stringify(r.data).includes('form-content'));

  const last = await anyone.request('GET', `/api/check-in/${await issueForm('form-content', 6)}`);
  assert.notDeepEqual(last.data.questions, r.data.questions, 'week 6 asks the closing questions');
});

test('Opening a link changes nothing', async () => {
  await makeMentee('scanner');
  await setSwitch(owner, 'scanner', true);
  const token = await issueForm('scanner', 1);
  const snapshot = async () => JSON.stringify([
    await CheckInPlan.findOne({ menteeId: 'scanner' }).lean(),
    await CheckInForm.findOne({ menteeId: 'scanner' }).lean()
  ]);
  const earlier = await snapshot();
  await anyone.request('GET', `/api/check-in/${token}`);
  await anyone.request('GET', `/api/check-in/${token}/stop`);
  assert.equal(await snapshot(), earlier);
  assert.equal((await send(token, ANSWERS)).status, 200, 'the link still works after being opened');
});

test('A link takes one set of answers, then refuses', async () => {
  await makeMentee('once');
  const token = await issueForm('once', 1);
  assert.equal((await send(token, ANSWERS)).status, 200);
  const again = await send(token, ['changed', '', '']);
  assert.equal(again.status, 410);
  assert.equal(again.data.error, 'already_answered');
  const reopened = await anyone.request('GET', `/api/check-in/${token}`);
  assert.equal(reopened.status, 410);
  assert.deepEqual([again.data, reopened.data], Array(2).fill({ error: 'already_answered', week: 1 }), 'the week and nothing else');
  assert.equal((await CheckInForm.findOne({ menteeId: 'once' })).answers[0].answer, 'Added a role');
});

test('Ten submits at once save one set of answers', async () => {
  await makeMentee('parallel');
  const token = await issueForm('parallel', 1);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => send(token, [`try ${i}`, '', ''])));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 410).length, 9);
});

test('A made-up link and an expired link are refused', async () => {
  const fake = 'a'.repeat(64);
  assert.equal((await anyone.request('GET', `/api/check-in/${fake}`)).status, 404);
  assert.equal((await send(fake, ANSWERS)).status, 404);
  assert.equal((await anyone.request('POST', `/api/check-in/${fake}/stop`)).status, 404);

  await makeMentee('late');
  const token = await issueForm('late', 1, new Date(Date.now() - 15 * DAY));
  assert.equal((await anyone.request('GET', `/api/check-in/${token}`)).data.error, 'expired');
  assert.equal((await send(token, ANSWERS)).status, 410);
  assert.equal((await CheckInForm.findOne({ menteeId: 'late' })).submittedAt, null);
});

test('Badly formed or empty answers are refused, and the link still works after', async () => {
  await makeMentee('bad-answers');
  const token = await issueForm('bad-answers', 1);
  for (const bad of [undefined, 'text', [], ['one'], ['a', 'b', 'c', 'd'], [1, 2, 3], [{}, '', ''], ['x'.repeat(2001), '', ''], ['', ' ', '']]) {
    assert.equal((await send(token, bad)).status, 400, `expected 400 for ${String(JSON.stringify(bad)).slice(0, 40)}`);
  }
  assert.equal((await send(token, ANSWERS)).status, 200);
});

test('Only the hash of a link token is stored', async () => {
  await makeMentee('hashed');
  const token = await issueForm('hashed', 1);
  assert.ok(!JSON.stringify(await CheckInForm.findOne({ menteeId: 'hashed' }).lean()).includes(token));
});

test('A veteran who opts out stays out', async () => {
  await makeMentee('opt-out');
  await setSwitch(owner, 'opt-out', true);
  // An expired link must still be able to stop the emails.
  const token = await issueForm('opt-out', 1, new Date(Date.now() - 15 * DAY));
  assert.equal((await anyone.request('POST', `/api/check-in/${token}/stop`)).status, 200);
  assert.equal((await setSwitch(owner, 'opt-out', true)).status, 409);
  const plan = await CheckInPlan.findOne({ menteeId: 'opt-out' });
  assert.equal(plan.active, false);
  assert.equal(plan.stoppedBy, 'veteran');
});

test('Check-in data is not on the mentee record and a veteran cannot change it there', async () => {
  await makeMentee('separate');
  await setSwitch(owner, 'separate', true);
  await send(await issueForm('separate', 1), ['a very findable answer', '', '']);

  const veteran = newClient(server.baseUrl);
  assert.equal((await veteran.request('POST', '/api/mentee/separate/verify-pin', { pin: '123456' })).status, 200);
  const put = await veteran.request('PUT', '/api/mentee/separate', { active: false, stoppedBy: 'veteran', weeksSent: 6 });
  const read = await veteran.request('GET', '/api/mentee/separate');
  for (const r of [put, read]) {
    assert.ok(!JSON.stringify(r.data).includes('findable'));
    assert.equal(r.data.weeksSent, undefined);
  }
  const plan = await CheckInPlan.findOne({ menteeId: 'separate' });
  assert.equal(plan.active, true);
  assert.equal(plan.weeksSent, 0);
});
