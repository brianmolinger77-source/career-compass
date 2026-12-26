// Isolated tests for what the check-in page says when a link can't be used
// (THE-188). They load the real browser app in a pretend browser (jsdom) and
// answer its request with each refusal the server can give.
//
// Needs the browser app's packages: npm ci --prefix client

const { test, before, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { JSDOM } = require('jsdom');

const CLIENT = path.join(__dirname, '..', '..', 'client');
let bundle;
let dom;

before(async () => {
  const result = await require(path.join(CLIENT, 'node_modules', 'esbuild')).build({
    stdin: {
      contents: "import React from 'react'\nimport { createRoot } from 'react-dom/client'\nimport App from './App'\ncreateRoot(document.getElementById('root')).render(<App />)",
      resolveDir: path.join(CLIENT, 'src'),
      loader: 'jsx'
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    loader: { '.js': 'jsx', '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' }
  });
  bundle = result.outputFiles[0].text;
});

afterEach(() => { if (dom) dom.window.close(); dom = null; });

// Opens the page and returns what it says once it has loaded.
async function openWith(status, data) {
  dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost/check-in/abc', runScripts: 'outside-only', pretendToBeVisual: true
  });
  dom.window.fetch = async () => ({ ok: false, status, json: async () => data });
  dom.window.eval(bundle);
  for (let i = 0; i < 200; i++) {
    const message = dom.window.document.querySelector('[role=status]');
    if (message) return { message: message.textContent, page: dom.window.document.body.textContent };
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('the page never showed a message');
}

test('An answered link names its week, points to a newer email, and can still stop the emails', async () => {
  const { message, page } = await openWith(410, { error: 'already_answered', week: 3 });
  assert.equal(message, 'You already answered the week 3 check-in. Thank you. If you have a newer email from us, use the link in that one.');
  assert.match(page, /Stop these weekly emails/);
});

test('A closed link says so, and can still stop the emails', async () => {
  const { message, page } = await openWith(410, { error: 'expired' });
  assert.match(message, /This check-in has closed/);
  assert.match(page, /Stop these weekly emails/);
});

test('A bad link and a server failure get their own messages, with no stop button', async () => {
  const bad = await openWith(404, { error: 'not_found' });
  assert.match(bad.message, /This link does not work/);
  assert.doesNotMatch(bad.page, /Stop these weekly emails/);
  dom.window.close();
  const failed = await openWith(500, { error: 'Failed to load the form' });
  assert.match(failed.message, /The page did not load/);
  assert.doesNotMatch(failed.page, /Stop these weekly emails/);
});
