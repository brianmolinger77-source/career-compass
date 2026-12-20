// Isolated tests for the IDs the server makes for new roles and mentor comments.
// These IDs come from Node's built-in crypto.randomUUID() (THE-182 step 2
// replaced the uuid package). Rules under test:
//   - adding a role gives it a version 4 UUID, different every time
//   - adding a mentor comment gives it a version 4 UUID, different every time

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcrypt');
const { startServer, newClient, SERVER_DIR } = require('./helpers');

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let server;
let mentor;

before(async () => {
  server = await startServer();
  const Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  const hash = await bcrypt.hash('owner-password', 4);
  await Mentor.create({ id: 'owner', name: 'Owner Mentor', email: 'owner@example.com', passwordHash: hash, role: 'mentor' });
  await Mentee.create({ id: 'id-check', name: 'id-check', pin: '123456', mentorId: 'owner' });
  mentor = newClient(server.baseUrl);
  const login = await mentor.request('POST', '/api/mentor/login', { email: 'owner@example.com', password: 'owner-password' });
  assert.equal(login.status, 200, 'mentor login must work for this test');
});

after(async () => {
  if (server) await server.stop();
});

test('A new role gets a fresh version 4 UUID', async () => {
  const first = await mentor.request('POST', '/api/mentee/id-check/roles');
  const second = await mentor.request('POST', '/api/mentee/id-check/roles');
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const ids = second.data.roles.map((r) => r.id);
  assert.equal(ids.length, 2);
  for (const id of ids) assert.match(id, UUID_V4);
  assert.notEqual(ids[0], ids[1], 'two roles must not share an ID');
});

test('A new mentor comment gets a fresh version 4 UUID', async () => {
  const body = { section: 'roles', comment: 'Nice work' };
  const first = await mentor.request('POST', '/api/mentor/mentee/id-check/comments', body);
  const second = await mentor.request('POST', '/api/mentor/mentee/id-check/comments', body);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const ids = second.data.mentorComments.map((c) => c.id);
  assert.equal(ids.length, 2);
  for (const id of ids) assert.match(id, UUID_V4);
  assert.notEqual(ids[0], ids[1], 'two comments must not share an ID');
});
