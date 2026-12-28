// Isolated tests for the note above AI output (THE-157).
//
// These load the real browser app in a pretend browser (jsdom), feed it a
// made-up veteran, open each screen, and check that the right note sits above
// the AI text. No network, no database, no AI calls.
//
// Needs the browser app's packages: npm ci --prefix client

const { test, before, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const CLIENT = path.join(__dirname, '..', '..', 'client');

// The wording Brian approved on December 22, 2026. Changing it is a copy
// decision, so a change should fail here first.
const FEEDBACK = "AI wrote this from what you entered. It's a starting point, not a verdict, and it can get things wrong. You know your story best.";
const DRAFT = "AI wrote this draft from what you entered. Check every fact, and change anything that isn't right or doesn't sound like you before you use it.";
const MENTOR = 'AI wrote the themes, feedback and story on this page from what Pat Sample entered. Treat them as a starting point and check them together.';

const NOW = '2026-12-01T12:00:00Z';
const comparison = (tag) => ({
  aligns: [{ label: `AI-${tag}`, detail: 'detail' }], differences: [], unknowns: [], conflicts: []
});

// Every piece of AI text starts with "AI-" so the tests can find it.
function sampleMentee() {
  const text = { whatIDid: 'did', howIDidIt: 'how', impact: 'impact' };
  return {
    id: 'pat-sample',
    name: 'Pat Sample',
    passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't', tableStakesTags: [],
    careerThread: 'thread',
    mentorComments: [],
    roles: [
      { id: 'r1', title: 'Role one', ...text, lastAnalyzed: NOW, aiFeedback: { priorityAction: 'AI-role-feedback', jargonFlags: [] } },
      { id: 'r2', title: 'Role two', ...text }
    ],
    themes: ['AI-theme'],
    generatedNarrative: 'AI-story',
    narrativeGeneratedAt: NOW,
    psaAnalysis: { analyzedAt: NOW, coachingPriority: 'AI-psa' },
    readinessAnalysis: { analyzedAt: NOW, coachingPriority: 'AI-readiness' },
    resumeSummary: 'AI-resume',
    resumeBullets: { r1: ['bullet'] },
    resumeSkills: ['skill'],
    targetRoles: [
      { id: 't1', jobTitle: 'Target one', ...comparison('target') },
      { id: 't2', jobTitle: 'Target two', ...comparison('target-two') }
    ],
    targetRolePattern: 'AI-pattern',
    savedJobPostingText: 'posting',
    sessionPrepAgenda: { sessionGoal: 'AI-agenda', agendaItems: [], totalMinutes: 60 }
  };
}

// The same veteran before any AI feature has run.
function menteeWithoutAI() {
  const m = sampleMentee();
  delete m.roles[0].aiFeedback;
  for (const field of ['psaAnalysis', 'resumeBullets', 'resumeSummary', 'targetRoles', 'targetRolePattern', 'sessionPrepAgenda']) delete m[field];
  return m;
}

let bundle;
let dom;

before(async () => {
  const esbuildPath = path.join(CLIENT, 'node_modules', 'esbuild');
  assert.ok(fs.existsSync(esbuildPath), 'Browser app packages are missing. Run: npm ci --prefix client');
  const result = await require(esbuildPath).build({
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

async function waitFor(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const squash = (s) => s.replace(/\s+/g, ' ').trim();
const pageText = () => squash(dom.window.document.body.textContent);

async function open(url, mentee, { mentor = false } = {}) {
  dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: `http://localhost${url}`, runScripts: 'outside-only', pretendToBeVisual: true
  });
  const { window } = dom;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.fetch = async (address) => {
    const at = String(address);
    let body = mentee;
    if (at.includes('/api/mentor/check')) body = { authenticated: true, role: mentor ? 'mentor' : 'superuser' };
    if (at.includes('evaluate-job-posting')) body = { ...comparison('job-eval'), mentee };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };
  window.eval(bundle);
  await waitFor(() => pageText().includes('Pat Sample'), 'the page to load');
}

function button(label) {
  const found = [...dom.window.document.querySelectorAll('button')].find((b) => squash(b.textContent).includes(label));
  assert.ok(found, `no button "${label}"`);
  return found;
}

async function clickTo(label, expected) {
  button(label).click();
  await waitFor(() => pageText().includes(expected), `"${expected}" after clicking "${label}"`);
}

const notes = (wording) => [...dom.window.document.querySelectorAll('p')].filter((p) => squash(p.textContent) === wording);

function assertNoteAbove(wording, aiText) {
  const found = notes(wording);
  assert.equal(found.length, 1, `expected one note with this wording, found ${found.length}: "${wording}"`);
  const { document, NodeFilter, Node } = dom.window;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode()) && !node.data.includes(aiText));
  assert.ok(node, `AI text "${aiText}" is not on the screen`);
  assert.ok(found[0].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING, `the note must come before "${aiText}"`);
  return found[0];
}

const SCREENS = [
  { tab: 'My Story', aiText: 'AI-story', wording: DRAFT },
  { tab: 'Passions & Strengths', aiText: 'AI-psa', wording: FEEDBACK },
  { tab: 'Resume', aiText: 'AI-resume', wording: DRAFT },
  { tab: 'Target Roles', aiText: 'AI-pattern', wording: FEEDBACK },
  { tab: 'Where You Stand', aiText: 'AI-readiness', wording: FEEDBACK }
];

test('Career History: the note sits above role feedback, only on the analyzed role', async () => {
  await open('/mentee/pat-sample', sampleMentee());
  assertNoteAbove(FEEDBACK, 'AI-role-feedback');
});

for (const { tab, aiText, wording } of SCREENS) {
  test(`${tab}: the note sits above the AI text`, async () => {
    await open('/mentee/pat-sample', sampleMentee());
    await clickTo(tab, aiText);
    assertNoteAbove(wording, aiText);
  });
}

test('Job Eval: the note appears with the result, above it', async () => {
  await open('/mentee/pat-sample', sampleMentee());
  await clickTo('Job Eval', 'Evaluate a Job Posting');
  assert.equal(notes(FEEDBACK).length, 0, 'no note before there is a result');
  await clickTo('Evaluate This Role', 'AI-job-eval');
  assertNoteAbove(FEEDBACK, 'AI-job-eval');
});

test('Session plan: the note sits above the plan', async () => {
  await open('/mentee/pat-sample', sampleMentee());
  await clickTo('Prepare for My Session', 'AI-agenda');
  assertNoteAbove(DRAFT, 'AI-agenda');
});

test('Resume: the note stays off the printed page', async () => {
  await open('/mentee/pat-sample', sampleMentee());
  await clickTo('Resume', 'AI-resume');
  assert.ok(assertNoteAbove(DRAFT, 'AI-resume').closest('.no-print'), 'the resume note needs the no-print class');
});

test('Before any AI output exists, no note shows', async () => {
  await open('/mentee/pat-sample', menteeWithoutAI());
  assert.equal(notes(FEEDBACK).length, 0, 'Career History');
  for (const [tab, expected] of [
    ['Passions & Strengths', 'Analyze My Passions'],
    ['Resume', 'Generate Resume Bullets'],
    ['Target Roles', 'No target roles added yet']
  ]) {
    await clickTo(tab, expected);
    assert.equal(notes(FEEDBACK).length + notes(DRAFT).length, 0, tab);
  }
});

test('Mentor view: one line in the banner, and no veteran notes', async () => {
  await open('/mentor/mentee/pat-sample', sampleMentee(), { mentor: true });
  await waitFor(() => pageText().includes('AI-readiness'), 'the AI panels');
  assert.equal(pageText().split(MENTOR).length - 1, 1, 'the mentor line should appear exactly once');
  assert.equal(notes(FEEDBACK).length + notes(DRAFT).length, 0, 'veteran wording must not show to a mentor');
});

// Wording Brian approved on December 28, 2026 (THE-195). Many veterans here
// have civilian jobs too, and the plan is not a year long.
test('Career History wording fits civilian jobs', async () => {
  const mentee = sampleMentee();
  mentee.roles[0].aiFeedback.jargonFlags = [{ term: 'WMS', explanation: 'e', suggestion: 's' }];
  await open('/mentee/pat-sample', mentee);
  assert.ok(pageText().includes('Terms to Translate (1)'));
  assert.ok(!pageText().includes('Military Jargon'));
  assert.ok(pageText().includes("Write this the way you'd explain it to someone who did the same job."));
  assert.ok(!pageText().includes('another service member'));
});

test('The welcome does not promise a year', async () => {
  await open('/mentee/pat-sample', { ...sampleMentee(), roles: [] });
  assert.ok(pageText().includes("everything we'll build together. There are no wrong answers here."));
});
