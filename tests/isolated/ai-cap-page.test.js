// Isolated tests for what a veteran sees at the AI limit (THE-36).
// The real browser app runs in a pretend browser (jsdom), and every AI request
// gets the server's "limit reached" answer. No network, no database, no AI.
//
// Needs the browser app's packages: npm ci --prefix client

const { test, before, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { JSDOM } = require('jsdom');

const CLIENT = path.join(__dirname, '..', '..', 'client');
const LIMIT = "You've reached today's limit for AI feedback. Your work is saved, and you can keep writing. AI feedback will be back tomorrow.";
const NOW = '2026-12-01T12:00:00Z';

let bundle, dom, aiCalls;
let aiAnswer = null; // Set to answer AI requests with something other than the limit.

before(async () => {
  const result = await require(path.join(CLIENT, 'node_modules', 'esbuild')).build({
    stdin: {
      contents: "import React from 'react'\nimport { createRoot } from 'react-dom/client'\nimport App from './App'\ncreateRoot(document.getElementById('root')).render(<App />)",
      resolveDir: path.join(CLIENT, 'src'),
      loader: 'jsx'
    },
    bundle: true, write: false, format: 'iife', jsx: 'automatic',
    loader: { '.js': 'jsx', '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' }
  });
  bundle = result.outputFiles[0].text;
});

afterEach(() => { if (dom) dom.window.close(); dom = null; aiAnswer = null; });

function sampleMentee(changes = {}) {
  const text = { whatIDid: 'did', howIDidIt: 'how', impact: 'impact' };
  const target = (id) => ({ id, jobTitle: id, aligns: [], differences: [], unknowns: [], conflicts: [] });
  return {
    id: 'pat-sample', name: 'Pat Sample',
    passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't', tableStakesTags: [],
    careerThread: 'thread', mentorComments: [],
    roles: [{ id: 'r1', title: 'Role one', ...text }, { id: 'r2', title: 'Role two', ...text }],
    themes: ['theme'], generatedNarrative: 'story', narrativeGeneratedAt: NOW,
    readinessAnalysis: { analyzedAt: NOW, coachingPriority: 'readiness' },
    psaAnalysis: { analyzedAt: NOW, coachingPriority: 'psa' },
    resumeSummary: 'summary', resumeBullets: { r1: ['bullet'] }, resumeSkills: ['skill'],
    targetRoles: [target('t1'), target('t2')], savedJobPostingText: 'posting',
    ...changes
  };
}

const squash = (s) => s.replace(/\s+/g, ' ').trim();
const pageText = () => squash(dom.window.document.body.textContent);
async function waitFor(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function open(url, mentee) {
  aiCalls = [];
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `http://localhost${url}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.console.error = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.fetch = async (address) => {
    const at = String(address);
    if (/\/api\/(analyze|generate|regenerate|evaluate)-/.test(at)) {
      aiCalls.push(at);
      if (aiAnswer) return { ok: true, status: 200, json: async () => structuredClone(aiAnswer) };
      return { ok: false, status: 429, json: async () => ({ error: LIMIT, limit: 'daily' }) };
    }
    const body = at.includes('/api/mentor/check') ? { authenticated: true, role: 'superuser' } : mentee;
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };
  window.eval(bundle);
  await waitFor(() => pageText().includes('Pat Sample'), 'the page to load');
}

function click(label) {
  const found = [...dom.window.document.querySelectorAll('button')].find((b) => squash(b.textContent).includes(label) && !b.disabled);
  assert.ok(found, `no button "${label}" on: ${[...dom.window.document.querySelectorAll('button')].map((b) => squash(b.textContent)).join(' | ')}`);
  found.click();
}

// The page to open, the buttons to click in order, and the AI request the last one makes.
const SCREENS = [
  ['role feedback', '/mentee/pat-sample', ['Analyze'], 'analyze-role'],
  ['story', '/mentee/pat-sample', ['My Story', 'Regenerate'], 'generate-narrative'],
  ['passions and strengths', '/mentee/pat-sample', ['Passions & Strengths', 'Analyze My Passions'], 'analyze-psa'],
  ['resume bullets', '/mentee/pat-sample', ['Resume', 'Regenerate Bullets'], 'generate-resume-bullets'],
  ['resume summary', '/mentee/pat-sample', ['Resume', 'Regenerate Summary'], 'regenerate-summary'],
  ['target role pattern', '/mentee/pat-sample', ['Target Roles', 'Pattern'], 'generate-target-role-pattern'],
  ['job posting', '/mentee/pat-sample', ['Job Eval', 'Evaluate This Role'], 'evaluate-job-posting'],
  ['session plan', '/mentee/pat-sample', ['Prepare for My Session', 'Generate Session Plan'], 'generate-session-prep'],
  ['mentor: story', '/mentor/mentee/pat-sample', ['Career Story'], 'generate-narrative'],
  ['mentor: passions and strengths', '/mentor/mentee/pat-sample', ['Re-Analyze'], 'analyze-psa']
];

for (const [name, url, clicks, request] of SCREENS) {
  test(`${name}: shows the limit message and does not try again`, async () => {
    await open(url, sampleMentee());
    for (const label of clicks) {
      click(label);
      await new Promise((r) => setTimeout(r, 30));
    }
    await waitFor(() => pageText().includes(LIMIT), `the limit message; requests: ${aiCalls}`);
    // The old retry waited 1.5 seconds.
    if (['analyze-role', 'analyze-psa'].includes(request)) await new Promise((r) => setTimeout(r, 1700));
    assert.deepEqual(aiCalls, [`/api/${request}`]);
  });
}

test('target role: shows the limit message', async () => {
  await open('/mentee/pat-sample', sampleMentee());
  click('Target Roles');
  await waitFor(() => dom.window.document.querySelector('input[type=text]'), 'the job title box');
  const box = dom.window.document.querySelector('input[type=text]');
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(box, 'Project manager');
  box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  click('Analyze This Role');
  await waitFor(() => pageText().includes(LIMIT), 'the limit message');
  assert.deepEqual(aiCalls, ['/api/analyze-target-role']);
});

test('Where You Stand: says why the automatic read did not run', async () => {
  await open('/mentee/pat-sample', sampleMentee({ readinessAnalysis: null }));
  await waitFor(() => aiCalls.length === 1, 'the automatic request');
  click('Where You Stand');
  await waitFor(() => pageText().includes(LIMIT), 'the limit message');
  assert.deepEqual(aiCalls, ['/api/analyze-readiness']);
});

test('resume bullets: when no summary passed the check, the old one stays and the page says so', async () => {
  aiAnswer = { roleBullets: { r1: ['new bullet'] }, resumeSummary: 'summary', summaryFailed: true, mentee: sampleMentee() };
  await open('/mentee/pat-sample', sampleMentee());
  click('Resume');
  await new Promise((r) => setTimeout(r, 30));
  click('Regenerate Bullets');
  await waitFor(() => pageText().includes('Summary generation unavailable right now'), 'the message to try again');
});
