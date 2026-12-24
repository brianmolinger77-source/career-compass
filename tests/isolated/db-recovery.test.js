// Isolated tests for recovery after a database outage (THE-183).
//
// Unlike the other isolated tests, these start the real server/index.js as its
// own process, because the bug lives in how that file connects at start-up.
// The database is an in-memory MongoDB that the test stops and starts on the
// same port, like a brief outage at the database provider.
//
// Rules under test:
//   - a server that starts while the database is down does not crash
//   - a request that arrives while the database is down gets a plain 503 that
//     carries no internal error text
//   - pages and scripts load while the database is down, even with a login cookie
//   - once the database is back, the same server answers normally, without a
//     restart (the December 12 outage stayed down until a redeploy)
//   - a server that was connected rides out an outage that starts later

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { MongoMemoryServer } = require('mongodb-memory-server-core');
const signature = require('cookie-signature');
const { MongoClient } = require('mongodb');
const bcrypt = require('bcrypt');

const REPO_DIR = path.join(__dirname, '..', '..');
const SECRET = 'db-recovery-test-secret';
// Short connection limits keep the test quick. Production uses the defaults.
const CONNECT_LIMIT_MS = 2000;

// A login cookie, signed the way express-session signs one. The session it
// names doesn't exist, which is fine: reading it still needs the database.
const COOKIE = 'connect.sid=' + encodeURIComponent('s:' + signature.sign('db-recovery-session', SECRET));

// A stand-in for the built client, so the test can fetch a page and a script.
// client/dist is gitignored, so these files are never committed.
const DIST = path.join(REPO_DIR, 'client', 'dist');
const ASSET = path.join(DIST, 'assets', 'db-recovery-test.js');
const INDEX = path.join(DIST, 'index.html');
let createdIndex = false;

let mongo;
let dbPort;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

before(async () => {
  fs.mkdirSync(path.dirname(ASSET), { recursive: true });
  fs.writeFileSync(ASSET, 'console.log("db-recovery-test");\n');
  if (!fs.existsSync(INDEX)) {
    fs.writeFileSync(INDEX, '<!doctype html><title>test</title>\n');
    createdIndex = true;
  }
  mongo = await MongoMemoryServer.create();
  dbPort = Number(new URL(mongo.getUri()).port);
});

after(async () => {
  if (mongo) await mongo.stop();
  fs.rmSync(ASSET, { force: true });
  if (createdIndex) fs.rmSync(INDEX, { force: true });
});

async function databaseDown() {
  await mongo.stop({ doCleanup: false, force: false });
}

async function databaseUp() {
  await mongo.start(true); // same port, as a real provider's address would be
}

// Starts server/index.js and waits until it is listening.
async function startApp() {
  const port = await freePort();
  const output = [];
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: REPO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      MONGODB_URI: `mongodb://127.0.0.1:${dbPort}/careercompass?serverSelectionTimeoutMS=${CONNECT_LIMIT_MS}`,
      DB_CONNECT_TIMEOUT_MS: String(CONNECT_LIMIT_MS),
      SESSION_SECRET: SECRET,
      RESEND_API_KEY: 're_test_dummy_key',
      FRONTEND_URL: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const app = { child, port, output, exitCode: null, exited: false };
  child.stdout.on('data', (d) => output.push(d.toString()));
  child.stderr.on('data', (d) => output.push(d.toString()));
  child.on('exit', (code) => { app.exited = true; app.exitCode = code; });

  const deadline = Date.now() + 15000;
  while (!output.join('').includes('server running')) {
    if (app.exited) throw new Error('server exited during start-up:\n' + output.join(''));
    if (Date.now() > deadline) throw new Error('server did not start:\n' + output.join(''));
    await sleep(50);
  }
  return app;
}

async function stopApp(app) {
  if (!app.exited) {
    const gone = new Promise((r) => app.child.once('exit', r));
    app.child.kill('SIGTERM');
    await gone;
  }
}

async function get(app, urlPath, { cookie = false, method = 'GET', body } = {}) {
  const res = await fetch(`http://127.0.0.1:${app.port}${urlPath}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie === true ? COOKIE : cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000)
  });
  const text = await res.text();
  const setCookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
  let data = text;
  try { data = JSON.parse(text); } catch { /* not JSON, keep the text */ }
  return { status: res.status, data, text, setCookie };
}

function assertAlive(app, when) {
  assert.equal(app.exited, false,
    `server process exited (code ${app.exitCode}) ${when}. Output:\n${app.output.join('').slice(-3000)}`);
}

// A 503 with a plain message, and nothing from inside the server.
function assertPlainOutage(res, label) {
  assert.equal(res.status, 503, `${label}: expected 503, got ${res.status} ${res.text.slice(0, 200)}`);
  assert.doesNotMatch(res.text, /ECONN|Mongo|Topology|timed out|selection/i,
    `${label}: response leaks internal detail: ${res.text.slice(0, 200)}`);
}

// Polls until the database read works again through this same server.
async function waitForRecovery(app, cookie) {
  const deadline = Date.now() + 30000;
  let last;
  while (Date.now() < deadline) {
    assertAlive(app, 'while waiting for recovery');
    last = await get(app, '/api/mentee/no-such-mentee', { cookie });
    if (last.status === 404) return last;
    await sleep(500);
  }
  assert.fail(`no recovery within 30 seconds after the database came back; last answer ${last.status} ${last.text.slice(0, 200)}`);
}

test('Starts while the database is down: does not crash, and recovers when it returns', async () => {
  await databaseDown();
  const app = await startApp();
  try {
    // Longer than the connection limit, so any start-up attempt has failed by now.
    await sleep(CONNECT_LIMIT_MS * 2 + 1000);
    assertAlive(app, 'after the first connection attempt failed');

    assertPlainOutage(await get(app, '/api/mentee/no-such-mentee'), 'mentee read while down');
    assertPlainOutage(await get(app, '/api/health'), 'health while down');
    assertAlive(app, 'after a request during the outage');

    await databaseUp();
    const res = await waitForRecovery(app, false);
    assert.deepEqual(res.data, { error: 'Mentee not found' });
    assert.deepEqual((await get(app, '/api/health')).data, { ok: true }, 'health after recovery');
  } finally {
    await stopApp(app);
  }
});

test('A logged-in request waiting when the first connection fails: server survives and recovers (December 12)', async () => {
  await databaseDown();
  const app = await startApp();
  try {
    // These requests are already waiting when the first connection attempt fails.
    const [apiRes, checkRes] = await Promise.all([
      get(app, '/api/mentee/no-such-mentee', { cookie: true }),
      get(app, '/api/mentor/check', { cookie: true })
    ]);
    assertPlainOutage(apiRes, 'mentee read with cookie while down');
    assertPlainOutage(checkRes, 'mentor check with cookie while down');
    assertAlive(app, 'after logged-in requests during the outage');

    // Pages and scripts don't need the database, even with a login cookie.
    const script = await get(app, '/assets/db-recovery-test.js', { cookie: true });
    assert.equal(script.status, 200, `script with cookie while down: ${script.status} ${script.text.slice(0, 200)}`);
    const page = await get(app, '/mentee/test-mentee', { cookie: true });
    assert.equal(page.status, 200, `page with cookie while down: ${page.status} ${page.text.slice(0, 200)}`);

    await databaseUp();
    await waitForRecovery(app, true);
    const check = await get(app, '/api/mentor/check', { cookie: true });
    assert.equal(check.status, 200, `mentor check after recovery: ${check.status} ${check.text.slice(0, 200)}`);
    assert.equal(check.data.authenticated, false);
  } finally {
    await stopApp(app);
  }
});

test('Connected first, then a database outage: rides it out and recovers', async () => {
  // Guards the case that already works today, so the fix can't break it.
  await databaseUp().catch(() => {}); // up already if the last test left it up
  const app = await startApp();
  try {
    await waitForRecovery(app, true);

    await databaseDown();
    const during = await get(app, '/api/mentee/no-such-mentee', { cookie: true });
    assert.notEqual(during.status, 200, 'a database read cannot succeed while the database is down');
    assert.doesNotMatch(during.text, /ECONN|Mongo|Topology/i,
      `response during the outage leaks internal detail: ${during.text.slice(0, 200)}`);
    assertAlive(app, 'during an outage that started after connecting');
    // The outside monitor must see this kind of outage too, and get an answer.
    const asked = Date.now();
    assertPlainOutage(await get(app, '/api/health'), 'health during a later outage');
    assert.ok(Date.now() - asked < 10000, 'health took too long to answer');

    await databaseUp();
    await waitForRecovery(app, true);
  } finally {
    await stopApp(app);
  }
});

test('A real mentor login is kept in the database session store, and survives an outage', async () => {
  // The other isolated tests use an in-memory session store. This one checks
  // the real store, which now rides on the app's own database connection.
  await databaseUp().catch(() => {});
  const direct = new MongoClient(mongo.getUri());
  await direct.connect();
  try {
    await direct.db('test').collection('mentors').deleteMany({ id: 'recovery-mentor' });
    await direct.db('test').collection('mentors').insertOne({
      id: 'recovery-mentor',
      name: 'Recovery Mentor',
      email: 'recovery@example.com',
      passwordHash: await bcrypt.hash('recovery-password-123', 4),
      role: 'mentor',
      isActive: true,
      loginFailedAttempts: 0,
      loginLockLevel: 0,
      loginLockedUntil: null
    });

    const app = await startApp();
    try {
      const login = await get(app, '/api/mentor/login', {
        method: 'POST',
        body: { email: 'recovery@example.com', password: 'recovery-password-123' }
      });
      assert.equal(login.status, 200, `login: ${login.status} ${login.text.slice(0, 200)}`);
      assert.match(login.setCookie, /^connect\.sid=/, 'login sets a session cookie');

      let check = await get(app, '/api/mentor/check', { cookie: login.setCookie });
      assert.equal(check.data.authenticated, true, 'the session is recognized right after login');

      // The session is saved in the database named in MONGODB_URI, as before the fix.
      const saved = await direct.db('careercompass').collection('sessions').countDocuments();
      assert.ok(saved >= 1, 'a session document is saved in careercompass.sessions');
      const indexes = await direct.db('careercompass').collection('sessions').indexes();
      assert.ok(indexes.some((i) => i.key && i.key.expires === 1 && i.expireAfterSeconds === 0),
        'expired sessions are cleaned up by a TTL index on expires');

      await databaseDown();
      await databaseUp();
      await waitForRecovery(app, login.setCookie);
      check = await get(app, '/api/mentor/check', { cookie: login.setCookie });
      assert.equal(check.status, 200, `mentor check after the outage: ${check.status} ${check.text.slice(0, 200)}`);
      assert.equal(check.data.authenticated, true, 'the mentor is still logged in after the outage');
    } finally {
      await stopApp(app);
    }
  } finally {
    await direct.close();
  }
});
