// Isolated tests for the CORS rule in server/utils/corsOptions.js.
// No database is needed. Each test sends a real HTTP request with chosen
// Origin and Host headers to a tiny server that uses the same cors setup and
// the same kind of global error handler as server/index.js.
//
// Rules under test:
//   - no Origin header: allowed (scripts, curl, the deep test)
//   - Origin equal to the host the request was sent to: allowed. This is what
//     makes preview and per-deployment addresses work.
//   - FRONTEND_URL and the two localhost development addresses: allowed
//   - anything else, including look-alike hosts, another port, "null" and
//     non-web schemes: refused with 500, and the route never runs

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');

const SERVER_DIR = path.join(__dirname, '..', '..', 'server');
const PROD = 'career-compass-five-eta.vercel.app';
const PREVIEW = 'career-compass-git-some-branch-brianmolinger77-7779s-projects.vercel.app';

let server;
let port;
let routeRuns = 0;

before(async () => {
  process.env.FRONTEND_URL = `https://${PROD}`;
  const { corsOptionsDelegate } = require(path.join(SERVER_DIR, 'utils', 'corsOptions'));

  const app = express();
  app.use(cors(corsOptionsDelegate));
  app.use(express.json());
  app.post('/api/ping', (req, res) => { routeRuns += 1; res.json({ ok: true }); });
  // Same shape as the global error handler in server/index.js.
  app.use((err, req, res, next) => {
    res.status(500).json({ error: 'Internal server error', message: err.message });
  });

  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  port = server.address().port;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

// Sends a request with exactly the Host and Origin headers given.
function send({ method = 'POST', host, origin, extraHeaders = {} }) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host, 'Content-Type': 'application/json', ...extraHeaders };
    if (origin !== undefined) headers.Origin = origin;
    const req = http.request({ host: '127.0.0.1', port, path: '/api/ping', method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

async function expectAllowed(opts, label) {
  const before = routeRuns;
  const res = await send(opts);
  assert.equal(res.status, 200, `${label}: expected 200, got ${res.status} ${res.body}`);
  assert.equal(routeRuns, before + 1, `${label}: the route should have run`);
  return res;
}

async function expectRefused(opts, label) {
  const before = routeRuns;
  const res = await send(opts);
  assert.equal(res.status, 500, `${label}: expected 500, got ${res.status}`);
  assert.match(res.body, /Not allowed by CORS/, `${label}: expected the CORS refusal`);
  assert.equal(routeRuns, before, `${label}: the route must not run`);
  assert.equal(res.headers['access-control-allow-origin'], undefined, `${label}: no allow-origin header`);
}

test('no Origin header is allowed (scripts and the deep test)', async () => {
  const res = await expectAllowed({ host: PROD }, 'no origin');
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('a preview page calling its own preview address is allowed', async () => {
  const origin = `https://${PREVIEW}`;
  const res = await expectAllowed({ host: PREVIEW, origin }, 'preview same-origin');
  assert.equal(res.headers['access-control-allow-origin'], origin);
  assert.equal(res.headers['access-control-allow-credentials'], 'true');
});

test('a preflight from the preview address gets permission', async () => {
  const origin = `https://${PREVIEW}`;
  const res = await send({
    method: 'OPTIONS',
    host: PREVIEW,
    origin,
    extraHeaders: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
  });
  assert.equal(res.status, 204, `expected 204, got ${res.status} ${res.body}`);
  assert.equal(res.headers['access-control-allow-origin'], origin);
});

test('FRONTEND_URL is allowed, as before', async () => {
  await expectAllowed({ host: PROD, origin: `https://${PROD}` }, 'FRONTEND_URL');
});

test('the local development address is allowed, as before', async () => {
  await expectAllowed({ host: 'localhost:3001', origin: 'http://localhost:5173' }, 'localhost:5173');
});

test('an outside site is refused and the route never runs', async () => {
  await expectRefused({ host: PREVIEW, origin: 'https://evil.example' }, 'outside site');
});

test('a look-alike host that only starts with our address is refused', async () => {
  await expectRefused({ host: PROD, origin: `https://${PROD}.evil.example` }, 'look-alike');
});

test('the same name on another port is refused', async () => {
  await expectRefused({ host: PREVIEW, origin: `https://${PREVIEW}:8443` }, 'other port');
});

test('the "null" origin and non-web schemes are refused', async () => {
  await expectRefused({ host: PREVIEW, origin: 'null' }, 'null origin');
  await expectRefused({ host: PREVIEW, origin: `ftp://${PREVIEW}` }, 'ftp scheme');
});
