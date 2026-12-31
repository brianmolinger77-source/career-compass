// Isolated tests for which fields PUT /api/mentee/:id may save (THE-166).
// Runs the real route code in server/routes/mentee.js against an in-memory
// database. Rules under test:
//   - the fields the app's screens save through this route still save
//   - every other field on the mentee record is refused with 400, for a
//     veteran and for a mentor, and nothing in that request is saved
//   - a veteran cannot use this route to clear their own PIN lock
//
// The protected list is worked out from the database schema, so a field added
// to the schema later is covered here without anyone remembering to add it.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcrypt');
const { startServer, newClient, SERVER_DIR } = require('./helpers');

const PIN = '123456';
const PASSWORD = 'owner-password';
const PRIVATE = '+pin +mentorNotes +pinFailedAttempts +pinLockLevel +pinLockedUntil';

// Every field a screen saves through this route, with a sample value.
const SCREEN_FIELDS = {
  roles: [{ id: 'role-1', title: 'Platoon Sergeant' }],
  passions: 'Teaching',
  strengths: 'Planning',
  aspirations: 'Lead a team',
  tableStakes: 'Clear mission',
  tableStakesTags: ['Small team'],
  careerThread: 'People count on me',
  resumeBullets: { 'role-1': ['Led 30 people'] },
  resumeCompetencies: ['Logistics'],
  resumeCertifications: ['PMP'],
  resumeEducation: ['BS'],
  savedJobPostingText: 'A job posting',
  sessionPrepInput: 'Talk about interviews',
  sessionPrepNotes: 'Went well'
};

// Ignored rather than refused, as before.
const IGNORED = ['id', 'createdAt', '_id', '__v'];

let server;
let Mentee;

before(async () => {
  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  await Mentor.create({ id: 'owner', name: 'Owner', email: 'owner@example.com', passwordHash, role: 'mentor' });
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash, role: 'superuser' });
});

after(async () => {
  if (server) await server.stop();
});

async function makeMentee(id) {
  await Mentee.create({ id, name: id, pin: PIN, mentorId: 'owner', mentorNotes: 'private note' });
}

const stored = (id) => Mentee.findOne({ id }).select(PRIVATE).lean();

async function veteran(id) {
  const c = newClient(server.baseUrl);
  const r = await c.request('POST', `/api/mentee/${id}/verify-pin`, { pin: PIN });
  assert.equal(r.data.verified, true, 'precondition: the PIN must verify');
  return c;
}

async function mentor(email) {
  const c = newClient(server.baseUrl);
  const r = await c.request('POST', '/api/mentor/login', { email, password: PASSWORD });
  assert.equal(r.status, 200, 'precondition: the mentor must log in');
  return c;
}

function protectedFields() {
  return Object.keys(Mentee.schema.paths).filter((f) => !(f in SCREEN_FIELDS) && !IGNORED.includes(f));
}

// A value of the right type for the field that differs from what is stored.
function planted(field) {
  const type = Mentee.schema.path(field).instance;
  if (field === 'pin') return '654321';
  if (type === 'Number') return 3;
  if (type === 'Date') return '2030-01-01T00:00:00.000Z';
  if (type === 'Array') return Mentee.schema.path(field).$isMongooseDocumentArray ? [{ id: 'planted' }] : ['planted'];
  if (type === 'Mixed') return { planted: true };
  return 'planted';
}

async function assertAllRefused(client, id) {
  const before = await stored(id);
  const saved = [];
  for (const field of protectedFields()) {
    const r = await client.request('PUT', `/api/mentee/${id}`, { [field]: planted(field) });
    if (r.status !== 400) saved.push(`${field} (HTTP ${r.status})`);
  }
  assert.deepEqual(saved, [], 'these protected fields were not refused');
  assert.deepEqual(await stored(id), before, 'the stored record must not change');
}

test('The protected list includes the fields that matter most', () => {
  const fields = protectedFields();
  for (const f of ['pin', 'mentorNotes', 'mentorId', 'mentorComments', 'readinessAnalysis', 'pinFailedAttempts', 'pinLockLevel', 'pinLockedUntil']) {
    assert.ok(fields.includes(f), `${f} should be protected`);
  }
});

test('A veteran can still save every field the screens save', async () => {
  await makeMentee('vet-saves');
  const c = await veteran('vet-saves');
  for (const [field, value] of Object.entries(SCREEN_FIELDS)) {
    const r = await c.request('PUT', '/api/mentee/vet-saves', { [field]: value });
    assert.equal(r.status, 200, `${field} should save`);
  }
  const doc = await stored('vet-saves');
  for (const [field, value] of Object.entries(SCREEN_FIELDS)) {
    if (field === 'roles') assert.equal(doc.roles[0].title, value[0].title);
    else assert.deepEqual(doc[field], value, `${field} should be stored`);
  }
});

test('The owning mentor can still save every field the screens save', async () => {
  await makeMentee('mentor-saves');
  const c = await mentor('owner@example.com');
  for (const [field, value] of Object.entries(SCREEN_FIELDS)) {
    const r = await c.request('PUT', '/api/mentee/mentor-saves', { [field]: value });
    assert.equal(r.status, 200, `${field} should save`);
  }
});

test('A veteran cannot save any protected field', async () => {
  await makeMentee('vet-refused');
  await assertAllRefused(await veteran('vet-refused'), 'vet-refused');
});

test('A mentor and the superuser cannot save protected fields through this route either', async () => {
  await makeMentee('mentor-refused');
  await assertAllRefused(await mentor('owner@example.com'), 'mentor-refused');
  await assertAllRefused(await mentor('boss@example.com'), 'mentor-refused');
});

test('One protected field refuses the whole request, so nothing is half saved', async () => {
  await makeMentee('mixed');
  const c = await veteran('mixed');
  const r = await c.request('PUT', '/api/mentee/mixed', { passions: 'Teaching', pin: '654321' });
  assert.equal(r.status, 400);
  assert.deepEqual(r.data, { error: 'These fields cannot be changed here', fields: ['pin'] });
  const doc = await stored('mixed');
  assert.equal(doc.passions, '');
  assert.equal(doc.pin, PIN);
});

test('A field name that is not on the record at all is refused', async () => {
  await makeMentee('unknown-field');
  const c = await veteran('unknown-field');
  const r = await c.request('PUT', '/api/mentee/unknown-field', { save: 'x' });
  assert.equal(r.status, 400);
});

test('A veteran who is already signed in cannot clear a PIN lock', async () => {
  await makeMentee('lock-clear');
  const c = await veteran('lock-clear');
  const guesser = newClient(server.baseUrl);
  let fifth;
  for (let i = 0; i < 5; i++) fifth = await guesser.request('POST', '/api/mentee/lock-clear/verify-pin', { pin: '000000' });
  assert.equal(fifth.status, 429, 'precondition: the 5th wrong try must lock the account');
  await c.request('PUT', '/api/mentee/lock-clear', { pinLockedUntil: null, pinLockLevel: 0 });
  const r = await guesser.request('POST', '/api/mentee/lock-clear/verify-pin', { pin: PIN });
  assert.equal(r.status, 429, 'the account must still be locked');
});

test('id and createdAt are still ignored, not refused', async () => {
  await makeMentee('ignored');
  const c = await veteran('ignored');
  const r = await c.request('PUT', '/api/mentee/ignored', { id: 'someone-else', createdAt: '2030-01-01', passions: 'Teaching' });
  assert.equal(r.status, 200);
  const doc = await stored('ignored');
  assert.equal(doc.id, 'ignored');
  assert.equal(doc.passions, 'Teaching');
});
