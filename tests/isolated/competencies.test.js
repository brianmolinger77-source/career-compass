// Isolated tests for the resume's Core Competencies (THE-165). Rules under test:
//   - the AI only suggests skills, and each needs proof the veteran wrote
//   - a skill that sounds bigger than the veteran's words is dropped
//   - generating a resume never changes the veteran's own list
//   - the page prints only what the veteran added, never a suggestion or theme
//
// The page tests load the real browser app in a pretend browser (jsdom).
// Needs the browser app's packages: npm ci --prefix client

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');
const { JSDOM } = require('jsdom');

const { startServer, newClient, SERVER_DIR } = require('./helpers');
const { checkedCompetencies } = require(path.join(SERVER_DIR, 'utils', 'competencyCheck'));

const CLIENT = path.join(__dirname, '..', '..', 'client');
const PASSWORD = 'right-password';
const RIDE = 'I rode along with every new driver before I signed off on them.';
const REAL = { skill: 'New driver training', quote: RIDE };

// Wording Brian approved on December 30, 2026.
const COMPETENCY_RULES = [
  'You will generate three things: (1) a Professional Summary, (2) resume bullet points for each role, and (3) suggested core competencies.',
  'The one exception is that a passage from Strengths may support a core competency.',
  `Suggest 4 to 8 skills the veteran could list on a resume, and fewer when their text supports fewer. The veteran will decide which ones to keep.

Each skill is 2 to 5 words and names something the veteran did, in words a civilian hiring manager would understand. Prefer the specific skill over the general one: "New driver training and licensing," not "Team development."

For each skill, copy the one passage that best shows it from the veteran's role text or Strengths. Copy it word for word, 4 to 25 words, with no changes. If no passage shows the skill, leave the skill out.

Never make the skill bigger than the passage. Do not add a word for size, reach, or level, such as "multi-site," "enterprise," "global," "strategic," "executive," or "expert," unless the veteran wrote it. Do not name a tool, certificate, clearance, or degree that the passage does not name. Do not suggest a skill that appears only in Aspirations.`
];
const THEME_RULE = "Each theme must be supported by what the veteran wrote about at least one role. Do not add a word for size, reach, or level, such as 'multi-site,' 'enterprise,' or 'global,' unless the veteran wrote it.";

// ── The check ────────────────────────────────────────────────────────────────
const vet = {
  name: 'Rose Waters',
  passages: [RIDE, 'Supervised the night shift, 22 people picking and loading for 60 stores.', 'My boss said I\u2019m the calmest\nperson in the building.'],
  ownText: `${RIDE} Supervised the night shift. Global Freight. My boss said I'm the calmest person in the building.`
};
const kept = (skill, quote) => checkedCompetencies([{ skill, quote }], vet).length === 1;

for (const [why, skill, quote] of [
  ['word for word', 'New driver training', RIDE],
  ['part of an answer, without its period', 'New driver training', 'rode along with every new driver'],
  ['typed with other quote marks, spacing and capitals', 'Calm under pressure', "my boss said I'm the calmest person in the building"],
  ['a size word the veteran wrote', 'Global freight driver training', RIDE]
]) test(`kept: ${why}`, () => assert.equal(kept(skill, quote), true));

for (const [why, skill, quote] of [
  ['a made-up passage', 'New driver training', 'I designed the national training program for drivers.'],
  ['one changed word', 'New driver training', 'I rode along with every senior driver before I signed off on them.'],
  ['two answers joined together', 'Night shift training', 'signed off on them. Supervised the night shift'],
  ['a passage that starts mid-word', 'Driver training', 'ode along with every new driver'],
  ['too few words to prove anything', 'Night shift supervision', 'the night shift'],
  ['no passage', 'New driver training', ''],
  ['"multi-site" was added', 'Multi-Site Driver Training', RIDE],
  ['"strategic" was added', 'Strategic driver training', RIDE],
  ['a length of time was added', '10 years driver training', RIDE],
  ['the veteran\'s name', 'Rose driver training', RIDE],
  ['an empty skill', ' ', RIDE]
]) test(`dropped: ${why}`, () => assert.equal(kept(skill, quote), false));

test('a repeated skill is offered once, and never more than 8', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ skill: `Skill ${String.fromCharCode(97 + i)}`, quote: RIDE }));
  assert.equal(checkedCompetencies([REAL, { ...REAL, skill: 'NEW driver training' }], vet).length, 1);
  assert.equal(checkedCompetencies(many, vet).length, 8);
  assert.deepEqual(checkedCompetencies(undefined, vet), []);
});

// ── The server ───────────────────────────────────────────────────────────────
let aiServer, server, boss, Mentee, bundle, dom;
let sent = [];
let competencies;
let whileAiWorks; // Runs before the stand-in AI answers.

before(async () => {
  aiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      sent.push(JSON.parse(body));
      if (whileAiWorks) await whileAiWorks();
      const reply = { bullets: { r1: ['new bullet'] }, summary: 'Leads drivers.', competencies, narrative: 'n', themes: ['Theme'], narrativeStrength: 's', refinementNote: 'r' };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(reply) }], usage: { input_tokens: 1, output_tokens: 1 }
      }));
    });
  });
  await new Promise((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${aiServer.address().port}`;
  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash: await bcrypt.hash(PASSWORD, 4), role: 'superuser' });
  boss = newClient(server.baseUrl);
  assert.equal((await boss.request('POST', '/api/mentor/login', { email: 'boss@example.com', password: PASSWORD })).status, 200);

  const built = await require(path.join(CLIENT, 'node_modules', 'esbuild')).build({
    stdin: {
      contents: "import React from 'react'\nimport { createRoot } from 'react-dom/client'\nimport App from './App'\ncreateRoot(document.getElementById('root')).render(<App />)",
      resolveDir: path.join(CLIENT, 'src'), loader: 'jsx'
    },
    bundle: true, write: false, format: 'iife', jsx: 'automatic',
    loader: { '.js': 'jsx', '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }
  });
  bundle = built.outputFiles[0].text;
});

after(async () => {
  if (aiServer) await new Promise((resolve) => { aiServer.close(resolve); aiServer.closeAllConnections(); });
  if (server) await server.stop();
});

beforeEach(async () => {
  sent = [];
  whileAiWorks = null;
  competencies = [REAL, { skill: 'Made-up skill', quote: 'I ran the whole company by myself.' }];
  await Mentee.deleteMany({});
  await Mentee.create({
    id: 'vet', name: 'Zebulon Quillfeather', strengths: 'calm', themes: ['AI-theme'],
    resumeSkills: ['Old AI skill'], resumeCompetencies: ['Forklift safety'],
    roles: [{ id: 'r1', title: 'Lead', organization: 'Warehouse', whatIDid: 'ran a crew', howIDidIt: RIDE, impact: 'z' }]
  });
});

const saved = () => Mentee.findOne({ id: 'vet' }).lean();
const generate = () => boss.request('POST', '/api/generate-resume-bullets', { menteeId: 'vet' });

test('generating saves only proven suggestions and leaves the veteran\'s list alone', async () => {
  const res = await generate();
  assert.equal(res.status, 200);
  assert.equal(res.data.competenciesOffered, 2);
  const now = await saved();
  assert.deepEqual(now.resumeCompetencySuggestions, [REAL]);
  assert.deepEqual(now.resumeCompetencies, ['Forklift safety']);
  assert.deepEqual(now.resumeSkills, ['Old AI skill'], 'the earlier list is kept');
});

test('a skill added while the AI is working is kept, and the resume still saves', async () => {
  whileAiWorks = () => boss.request('PUT', '/api/mentee/vet', { resumeCompetencies: ['Forklift safety', 'Added meanwhile'] });
  const res = await generate();
  assert.equal(res.status, 200);
  const now = await saved();
  assert.deepEqual(now.resumeCompetencies, ['Forklift safety', 'Added meanwhile']);
  assert.deepEqual(res.data.mentee.resumeCompetencies, ['Forklift safety', 'Added meanwhile']);
  assert.deepEqual(now.resumeBullets.r1, ['new bullet']);
});

test('the prompts carry the approved wording', async () => {
  await generate();
  for (const rule of COMPETENCY_RULES) assert.ok(sent[0].system.includes(rule), `missing: ${rule.slice(0, 60)}`);
  sent = [];
  await boss.request('POST', '/api/generate-narrative', { menteeId: 'vet' });
  assert.ok(sent[0].system.includes(THEME_RULE));
  assert.doesNotMatch(sent[0].system, /appear as Core Competencies/);
});

// ── The page ─────────────────────────────────────────────────────────────────
afterEach(() => { if (dom) dom.window.close(); dom = null; });

const squash = (s) => s.replace(/\s+/g, ' ').trim();
const pageText = () => squash(dom.window.document.body.textContent);
async function waitFor(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const text = { whatIDid: 'did', howIDidIt: 'how', impact: 'impact' };
const record = (extra) => ({
  id: 'pat-sample', name: 'Pat Sample', passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't', tableStakesTags: [],
  mentorComments: [], roles: [{ id: 'r1', title: 'One', ...text }, { id: 'r2', title: 'Two', ...text }],
  themes: ['AI-theme'], generatedNarrative: 'story', readinessAnalysis: { analyzedAt: '2026-12-01T12:00:00Z', coachingPriority: 'x' },
  resumeSummary: 'summary', resumeBullets: { r1: ['bullet'] },
  resumeSkills: [], resumeCompetencies: [], resumeCompetencySuggestions: [], ...extra
});

let puts, aiAnswer;
async function open(mentee) {
  puts = [];
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/mentee/pat-sample', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.fetch = async (address, options = {}) => {
    const at = String(address);
    let body = mentee;
    if (at.includes('/api/mentor/check')) body = { authenticated: true, role: 'superuser' };
    if (at.includes('generate-resume-bullets')) body = aiAnswer;
    if (options.method === 'PUT') {
      const patch = JSON.parse(options.body);
      puts.push(patch);
      mentee = body = { ...mentee, ...patch };
    }
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };
  window.eval(bundle);
  await waitFor(() => pageText().includes('Pat Sample'), 'the page to load');
  click('Resume');
  await waitFor(() => section(), 'the Core Competencies section');
}
function click(label) {
  const found = [...dom.window.document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || squash(b.textContent).includes(label));
  assert.ok(found, `no button "${label}"`);
  found.click();
}
const section = () => [...dom.window.document.querySelectorAll('#resume-preview section')].find((s) => s.querySelector('h2')?.textContent === 'Core Competencies');
// What is left of the section on paper.
function printed() {
  if (section().closest('.no-print')) return '';
  const copy = section().cloneNode(true);
  copy.querySelectorAll('.no-print').forEach((el) => el.remove());
  return squash(copy.textContent);
}

test('page: themes, suggestions and the earlier list never print by themselves', async () => {
  await open(record({ resumeSkills: ['Old AI skill'], resumeCompetencySuggestions: [REAL] }));
  const shown = squash(section().textContent);
  assert.ok(shown.includes('Suggested from your own words'));
  assert.ok(shown.includes('Add a skill only if you could back it up in an interview.'));
  assert.ok(shown.includes(`New driver trainingYou wrote: “${RIDE}”`));
  assert.ok(shown.includes('Old AI skillFrom your earlier list'));
  assert.ok(!shown.includes('AI-theme'));
  assert.equal(printed(), '');
  await new Promise((r) => setTimeout(r, 1700));
  assert.deepEqual(puts, [], 'opening the page must not save anything');
});

test('page: Add puts the skill on the resume and saves it, and removing it takes it off', async () => {
  await open(record({ resumeCompetencySuggestions: [REAL] }));
  click('Add skill: New driver training');
  await waitFor(() => printed().includes('New driver training'), 'the skill on the resume');
  assert.ok(!squash(section().textContent).includes('You wrote'), 'an added skill leaves the suggestions');
  await waitFor(() => puts.length === 1, 'the save');
  assert.deepEqual(puts[0], { resumeCompetencies: ['New driver training'] });
  click('Remove skill: New driver training');
  await waitFor(() => printed() === '', 'the skill to leave the resume');
  await waitFor(() => puts.length === 2, 'the second save');
  assert.deepEqual(puts[1], { resumeCompetencies: [] });
});

test('page: regenerating brings new suggestions and keeps the veteran\'s list', async () => {
  const start = record({ resumeCompetencies: ['Forklift safety'] });
  aiAnswer = { roleBullets: { r1: ['new bullet'] }, resumeSummary: 'summary', mentee: { ...start, resumeCompetencySuggestions: [REAL] } };
  await open(start);
  assert.ok(pageText().includes('No suggestions yet. Add more detail to your roles, or type a skill you want to claim.'));
  click('Regenerate Bullets');
  await waitFor(() => pageText().includes('You wrote'), 'the new suggestion');
  assert.ok(printed().includes('Forklift safety'));
  assert.ok(!printed().includes('New driver training'));
  // The suggestion is still there after leaving the tab and coming back.
  click('My Story');
  await waitFor(() => !section(), 'the other tab');
  click('Resume');
  await waitFor(() => section(), 'the resume again');
  assert.ok(pageText().includes('You wrote'));
});
