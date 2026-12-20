// Isolated tests for the production smoke check's rules (tests/smoke/smoke.js).
// No network: these feed known good and bad responses to the check functions.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { checkSmokeUrl, checkShell, checkMissing, checkStub, checkNoSession } = require(path.join(__dirname, '..', 'smoke', 'smoke.js'));

const headers = (cc) => new Headers(cc ? { 'cache-control': cc } : {});

test('address: production domain and team previews are accepted', () => {
  assert.equal(checkSmokeUrl('https://career-compass-five-eta.vercel.app'), null);
  assert.equal(checkSmokeUrl('https://career-compass-rf9q3wptb-brianmolinger77-7779s-projects.vercel.app'), null);
});

test('address: http, other hosts and look-alikes are refused', () => {
  for (const bad of [
    '',
    'not a url',
    'http://career-compass-five-eta.vercel.app',
    'https://career-compass-five-eta.vercel.app.evil.example',
    'https://evil.example/?x=-brianmolinger77-7779s-projects.vercel.app',
    'https://-brianmolinger77-7779s-projects.vercel.app'
  ]) {
    assert.notEqual(checkSmokeUrl(bad), null, `should refuse: ${bad}`);
  }
});

test('S3: the two-field stub with private, no-store passes', () => {
  const ok = { status: 200, data: { id: 'test-mentee', requiresPin: true }, headers: headers('private, no-store') };
  assert.equal(checkStub(ok, 'test-mentee'), null);
});

test('S3: a full record, an extra field, a wrong id or a cacheable reply fails', () => {
  const h = headers('private, no-store');
  assert.notEqual(checkStub({ status: 200, data: { id: 'test-mentee', requiresPin: true, name: 'Alex' }, headers: h }, 'test-mentee'), null);
  assert.notEqual(checkStub({ status: 200, data: { id: 'test-mentee', name: 'Alex', roles: [] }, headers: h }, 'test-mentee'), null);
  assert.notEqual(checkStub({ status: 200, data: { id: 'other', requiresPin: true }, headers: h }, 'test-mentee'), null);
  assert.notEqual(checkStub({ status: 200, data: { id: 'test-mentee', requiresPin: false }, headers: h }, 'test-mentee'), null);
  assert.notEqual(checkStub({ status: 200, data: { id: 'test-mentee', requiresPin: true }, headers: headers('public, max-age=60') }, 'test-mentee'), null);
  assert.notEqual(checkStub({ status: 404, data: { error: 'Mentee not found' }, headers: h }, 'test-mentee'), null);
});

test('S4: only a 401 without a list passes', () => {
  assert.equal(checkNoSession({ status: 401, data: { error: 'Unauthorized' } }), null);
  assert.notEqual(checkNoSession({ status: 200, data: [{ id: 'x' }] }), null);
  assert.notEqual(checkNoSession({ status: 500, data: {} }), null);
});

test('S1 and S2: the app page and the 404', () => {
  assert.equal(checkShell({ status: 200, data: '<div id="root"></div>' }), null);
  assert.notEqual(checkShell({ status: 200, data: '<html>Vercel login</html>' }), null);
  assert.notEqual(checkShell({ status: 500, data: 'error' }), null);
  assert.equal(checkMissing({ status: 404 }), null);
  assert.notEqual(checkMissing({ status: 200 }), null);
});
