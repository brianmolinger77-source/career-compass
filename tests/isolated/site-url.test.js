// Isolated tests for the address used in links the server hands out
// (server/utils/siteUrl.js). Rules under test:
//   - production always uses FRONTEND_URL
//   - a preview uses its own address, never FRONTEND_URL
//   - the request's Host header never changes the address, so a forged request
//     can't send a password-reset token to another site
//   - only the superuser can read the address route

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');
const { startServer, newClient, SERVER_DIR } = require('./helpers');
const { siteUrl } = require(path.join(SERVER_DIR, 'utils', 'siteUrl'));

const LIVE = 'https://live.example.com';
const BRANCH = 'app-git-some-branch.example.app';
const DEPLOYMENT = 'app-abc123.example.app';
const SETTINGS = ['VERCEL_ENV', 'VERCEL_BRANCH_URL', 'VERCEL_URL', 'FRONTEND_URL'];

const savedEnv = {};
const realFetch = globalThis.fetch;
let server;
let Mentor;
let emails = [];

function setEnv(values) {
  for (const k of SETTINGS) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
}
const asPreview = () => setEnv({ VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: BRANCH, VERCEL_URL: DEPLOYMENT, FRONTEND_URL: LIVE });
const asProduction = () => setEnv({ VERCEL_ENV: 'production', VERCEL_BRANCH_URL: BRANCH, VERCEL_URL: DEPLOYMENT, FRONTEND_URL: LIVE });

before(async () => {
  for (const k of SETTINGS) savedEnv[k] = process.env[k];
  // Catch emails on their way to Resend. Nothing leaves this machine.
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
    emails.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ id: 'test-email' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  server = await startServer();
  Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  const passwordHash = await bcrypt.hash('right-password', 4);
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash, role: 'superuser' });
  await Mentor.create({ id: 'other', name: 'Other', email: 'other@example.com', passwordHash, role: 'mentor' });
});

after(async () => {
  globalThis.fetch = realFetch;
  setEnv(savedEnv);
  if (server) await server.stop();
});

beforeEach(async () => {
  emails = [];
  // Clears the one-hour cooldown between reset emails.
  await Mentor.updateMany({}, { $unset: { resetPasswordExpiresAt: 1, resetPasswordTokenHash: 1 } });
});

async function loggedIn(id) {
  const c = newClient(server.baseUrl);
  const r = await c.request('POST', '/api/mentor/login', { email: `${id}@example.com`, password: 'right-password' });
  assert.equal(r.status, 200);
  return c;
}

// fetch does not allow a chosen Host header, so this uses http directly.
function forgotPassword(headers = {}) {
  const body = JSON.stringify({ email: 'boss@example.com' });
  const { port } = new URL(server.baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/mentor/forgot-password', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers }
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(body);
  });
}

test('Which address is used in each environment', () => {
  const all = { VERCEL_BRANCH_URL: BRANCH, VERCEL_URL: DEPLOYMENT, FRONTEND_URL: LIVE };
  assert.equal(siteUrl({ ...all, VERCEL_ENV: 'production' }), LIVE);
  assert.equal(siteUrl({ ...all, VERCEL_ENV: 'preview' }), `https://${BRANCH}`);
  assert.equal(siteUrl({ ...all, VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: '' }), `https://${DEPLOYMENT}`);
  assert.equal(siteUrl({ FRONTEND_URL: LIVE }), LIVE);
  assert.equal(siteUrl({}), 'http://localhost:5173');
});

test('A password-reset email from a preview links to that preview', async () => {
  asPreview();
  assert.equal(await forgotPassword(), 200);
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, new RegExp(`https://${BRANCH}/mentor/reset-password\\?token=[0-9a-f]{64}`));
  assert.ok(!emails[0].text.includes(LIVE));
});

test('A password-reset email from production links to the live site', async () => {
  asProduction();
  assert.equal(await forgotPassword(), 200);
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, new RegExp(`${LIVE}/mentor/reset-password\\?token=[0-9a-f]{64}`));
});

test('A forged Host header never reaches the email', async () => {
  for (const setup of [asPreview, asProduction]) {
    setup();
    emails = [];
    await Mentor.updateMany({}, { $unset: { resetPasswordExpiresAt: 1 } });
    assert.equal(await forgotPassword({ Host: 'evil.example.net', 'X-Forwarded-Host': 'evil.example.net' }), 200);
    assert.equal(emails.length, 1);
    assert.ok(!emails[0].text.includes('evil.example.net'));
  }
});

test('A new veteran\'s link uses the same address', async () => {
  const boss = await loggedIn('boss');
  asPreview();
  const p = await boss.request('POST', '/api/mentor/mentees', { name: 'Preview Vet', pin: '123456' });
  assert.equal(p.data.url, `https://${BRANCH}/mentee/preview-vet`);
  asProduction();
  const l = await boss.request('POST', '/api/mentor/mentees', { name: 'Live Vet', pin: '123456' });
  assert.equal(l.data.url, `${LIVE}/mentee/live-vet`);
});

test('Only the superuser can read the address', async () => {
  asPreview();
  const boss = await loggedIn('boss');
  const r = await boss.request('GET', '/api/mentor/link-address');
  assert.deepEqual([r.status, r.data], [200, { address: `https://${BRANCH}` }]);
  assert.equal((await (await loggedIn('other')).request('GET', '/api/mentor/link-address')).status, 403);
  assert.equal((await newClient(server.baseUrl).request('GET', '/api/mentor/link-address')).status, 401);
});
