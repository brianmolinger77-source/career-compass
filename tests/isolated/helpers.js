// Shared setup for the isolated tests.
//
// What "isolated" means: these tests run the real route and model code from
// server/, but against a throwaway MongoDB that lives only in memory for the
// length of the test run. No network database, no production data, no secrets.
//
// Each test file calls startServer() once. It returns a base URL and a
// helper to make requests that keep their own session cookie, like a browser.

process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || 're_test_dummy_key';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'isolated-test-secret';
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-dummy-key';

const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');

const SERVER_DIR = path.join(__dirname, '..', '..', 'server');

async function startServer() {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { dbName: 'test' });

  const menteeRoutes = require(path.join(SERVER_DIR, 'routes', 'mentee'));
  const mentorRoutes = require(path.join(SERVER_DIR, 'routes', 'mentor'));
  const checkInRoutes = require(path.join(SERVER_DIR, 'routes', 'checkIn'));
  const cronRoutes = require(path.join(SERVER_DIR, 'routes', 'cron'));
  const healthRoutes = require(path.join(SERVER_DIR, 'routes', 'health'));
  const aiRoutes = require(path.join(SERVER_DIR, 'routes', 'ai'));

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  // In-memory session store: fine for a test, never for production.
  app.use(session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false }));
  app.use('/api/mentee', menteeRoutes);
  app.use('/api/mentor', mentorRoutes);
  app.use('/api/check-in', checkInRoutes);
  app.use('/api/cron', cronRoutes);
  app.use('/api/health', healthRoutes);
  app.use('/api', aiRoutes);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
  }

  return { baseUrl, stop };
}

// A tiny client that remembers its session cookie, like one browser tab.
function newClient(baseUrl) {
  let cookie = '';
  async function request(method, urlPath, body) {
    const res = await fetch(baseUrl + urlPath, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (setCookies.length) cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }
  return { request };
}

// Walks any JSON value and reports whether a key with this name appears at any depth.
function hasKeyDeep(value, keyName) {
  if (Array.isArray(value)) return value.some((v) => hasKeyDeep(v, keyName));
  if (value && typeof value === 'object') {
    return Object.keys(value).some((k) => k === keyName || hasKeyDeep(value[k], keyName));
  }
  return false;
}

module.exports = { startServer, newClient, hasKeyDeep, SERVER_DIR };
