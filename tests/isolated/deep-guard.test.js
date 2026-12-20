// Isolated tests for the deep test's two safety locks (tests/deep/deep-test.js).
// No network: these call the guard functions directly.
//   Lock 1: only an https preview address on this Vercel team is accepted,
//           and the production domain is refused by name.
//   Lock 2: the dashboard list must be exactly the three test-region personas.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { checkBaseUrl, checkTestRegionList, wrongPinFor } = require(path.join(__dirname, '..', 'deep', 'deep-test.js'));

const PREVIEW = 'https://career-compass-rf9q3wptb-brianmolinger77-7779s-projects.vercel.app';

test('Lock 1: a preview address on this team is accepted', () => {
  assert.equal(checkBaseUrl(PREVIEW), null);
  assert.equal(checkBaseUrl('https://career-compass-git-previe-ebf7ad-brianmolinger77-7779s-projects.vercel.app'), null);
});

test('Lock 1: the production domain is refused by name', () => {
  assert.match(checkBaseUrl('https://career-compass-five-eta.vercel.app'), /production/);
  assert.match(checkBaseUrl('https://CAREER-COMPASS-FIVE-ETA.vercel.app/'), /production/);
});

test('Lock 1: other hosts, look-alikes, http and junk are refused', () => {
  for (const bad of [
    '',
    'not a url',
    'http://career-compass-rf9q3wptb-brianmolinger77-7779s-projects.vercel.app',
    'https://brianmolinger77-7779s-projects.vercel.app',
    'https://-brianmolinger77-7779s-projects.vercel.app',
    'https://career-compass-rf9q3wptb-brianmolinger77-7779s-projects.vercel.app.evil.example',
    'https://evil.example/?x=-brianmolinger77-7779s-projects.vercel.app',
    'https://localhost:3001'
  ]) {
    assert.notEqual(checkBaseUrl(bad), null, `should refuse: ${bad}`);
  }
});

test('Lock 2: exactly the three test personas passes, in any order', () => {
  assert.equal(checkTestRegionList([{ id: 'test-mentee' }, { id: 'maya-chen' }, { id: 'date-test' }]), null);
});

test('Lock 2: a production-like list is refused', () => {
  const prodLike = ['maya-chen', 'test-mentee', 'date-test', 'joel-meoak', 'matt-moore'].map((id) => ({ id }));
  assert.notEqual(checkTestRegionList(prodLike), null);
  assert.notEqual(checkTestRegionList([{ id: 'maya-chen' }, { id: 'test-mentee' }]), null);
  assert.notEqual(checkTestRegionList([]), null);
  assert.notEqual(checkTestRegionList({ error: 'Unauthorized' }), null);
});

test('wrongPinFor always gives a different 6-digit PIN', () => {
  for (const pin of ['000000', '123459', '999999', '472471']) {
    const w = wrongPinFor(pin);
    assert.match(w, /^\d{6}$/);
    assert.notEqual(w, pin);
  }
});
