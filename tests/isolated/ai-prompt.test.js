// Isolated tests for what the app tells the AI about a veteran (THE-192, 193, 194).
// A local stand-in for the AI service records each request. Rules under test:
//   - the session plan gets every job, with its employer and dates
//   - Where You Stand gets certificates and education, or is told none are entered
//   - every request that needs a form back sends it, matching the prompt (THE-160)
//   - no request carries the veteran's name, and every one says not to guess gender

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');

const PASSWORD = 'right-password';
// Wording Brian approved on December 28, 2026.
const GENDER_RULE = 'Never use he, she, his, him, or her for the veteran. The app does not ask, so any guess could be wrong. Say "you" or "the veteran." Do not use the veteran\'s name.';
const JOBS_RULE = 'The career history lists every job the veteran entered, with the employer. Treat a job as military only if its title or employer says so. Give the most weight to the most recent jobs, military or civilian. Do not guess at duties, training, or experience that is not written here. If a detail would help, ask the veteran to bring it.';
const CREDENTIAL_RULE = 'Certifications and education show what the veteran has entered in the app so far. Count anything listed as held. If they say "none entered yet," do not say or imply that the veteran lacks a credential. Say that none are entered yet, and that any they hold belong in the Resume tab. This applies to every part of the answer: do not write that a goal or experience is not backed by credentials.';
const AI_ENDPOINTS = [
  'analyze-role', 'generate-narrative', 'analyze-psa', 'generate-resume-bullets', 'regenerate-summary',
  'evaluate-job-posting', 'analyze-target-role', 'generate-target-role-pattern', 'generate-session-prep', 'analyze-readiness'
];

let aiServer, server, boss, Mentee;
let sent = [];
let reply; // What the stand-in AI answers.

before(async () => {
  aiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const { system, messages, output_config } = JSON.parse(body);
      sent.push({ system, message: messages[0].content, format: output_config?.format });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn',
        content: [{ type: 'text', text: reply }],
        usage: { input_tokens: 1, output_tokens: 1 }
      }));
    });
  });
  await new Promise((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${aiServer.address().port}`;

  const { startServer, newClient, SERVER_DIR } = require('./helpers');
  server = await startServer();
  Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));
  const Mentor = require(path.join(SERVER_DIR, 'models', 'Mentor'));
  await Mentor.create({ id: 'boss', name: 'Boss', email: 'boss@example.com', passwordHash: await bcrypt.hash(PASSWORD, 4), role: 'superuser' });
  boss = newClient(server.baseUrl);
  assert.equal((await boss.request('POST', '/api/mentor/login', { email: 'boss@example.com', password: PASSWORD })).status, 200);
});

after(async () => {
  if (aiServer) await new Promise((resolve) => { aiServer.close(resolve); aiServer.closeAllConnections(); });
  if (server) await server.stop();
});

beforeEach(async () => {
  sent = [];
  reply = '{"summary": "ok"}';
  const text = { whatIDid: 'x', howIDidIt: 'y', impact: 'z' };
  const target = (id) => ({ id, jobTitle: id, aligns: [], differences: [], unknowns: [], conflicts: [] });
  await Mentee.deleteMany({});
  await Mentee.create({
    id: 'vet', name: 'Zebulon Quillfeather', militaryBranch: 'U.S. Army',
    passions: 'p', strengths: 's', aspirations: 'a', tableStakes: 't', generatedNarrative: 'n',
    targetRoles: [target('t1'), target('t2')],
    roles: [
      { id: 'r1', title: 'Squad Leader', organization: 'U.S. Army', startYear: '2006', endYear: '2012', ...text },
      { id: 'r2', title: 'Shift Supervisor', organization: 'Grocery distributor', startYear: '2012', endYear: '', whatIDid: 'x' }
    ]
  });
});

async function ask(endpoint) {
  const res = await boss.request('POST', `/api/${endpoint}`, {
    menteeId: 'vet', roleId: 'r1', whatIDid: 'x', howIDidIt: 'y', impact: 'z', jobPostingText: 'A job', jobTitle: 'A job'
  });
  assert.equal(res.status, 200, `${endpoint} returned HTTP ${res.status}`);
  assert.equal(sent.length, 1);
  return sent[0];
}

test('the session plan gets every job with its employer and dates', async () => {
  const { system, message } = await ask('generate-session-prep');
  assert.match(message, /Squad Leader at U\.S\. Army \(2006 - 2012\)/);
  assert.match(message, /Shift Supervisor at Grocery distributor \(started 2012; end year not provided/);
  assert.ok(system.includes(JOBS_RULE), 'the approved rule about jobs is missing');
});

test('Where You Stand gets the certificates and education', async () => {
  await Mentee.updateOne({ id: 'vet' }, { resumeCertifications: ['OSHA 30', ''], resumeEducation: ['Associate degree'] });
  const { system, message } = await ask('analyze-readiness');
  assert.match(message, /CERTIFICATIONS: OSHA 30\n/);
  assert.match(message, /EDUCATION: Associate degree\n/);
  assert.ok(system.includes(CREDENTIAL_RULE), 'the approved rule about credentials is missing');
});

test('Where You Stand is told when no certificates or education are entered', async () => {
  // The Resume tab saves an empty line when one is added and left blank.
  await Mentee.updateOne({ id: 'vet' }, { resumeCertifications: [' '] });
  const { message } = await ask('analyze-readiness');
  assert.match(message, /CERTIFICATIONS: none entered yet\n/);
  assert.match(message, /EDUCATION: none entered yet\n/);
});

for (const endpoint of AI_ENDPOINTS) {
  test(`${endpoint}: no name is sent, and the rule against guessing gender is`, async () => {
    const { system, message } = await ask(endpoint);
    assert.doesNotMatch(system + message, /Zebulon|Quillfeather/);
    assert.ok(system.includes(GENDER_RULE), 'the approved rule about gender is missing');
  });
}

// Every field in a form, at any depth. Fails on an object the AI service would refuse.
function fields(schema) {
  if (schema.type === 'array') return fields(schema.items);
  if (schema.type !== 'object') return [];
  const names = Object.keys(schema.properties);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, names);
  return names.concat(...names.map((name) => fields(schema.properties[name])));
}

for (const endpoint of AI_ENDPOINTS.filter((name) => name !== 'generate-target-role-pattern')) {
  test(`${endpoint}: sends the form the reply must follow, and it matches the prompt`, async () => {
    const { system, format } = await ask(endpoint);
    assert.equal(format?.type, 'json_schema');
    const inForm = [...new Set(fields(format.schema))].filter((name) => !['r1', 'r2'].includes(name)).sort();
    const inPrompt = [...new Set([...system.matchAll(/"([a-z]\w*)":/g)].map((m) => m[1]))].sort();
    assert.deepEqual(inForm, inPrompt);
  });
}

test('resume bullets: the form lists this veteran\'s roles, and none of their text', async () => {
  const { format } = await ask('generate-resume-bullets');
  assert.deepEqual(format.schema.properties.bullets.required, ['r1', 'r2']);
  assert.doesNotMatch(JSON.stringify(format), /Squad|Army|Shift|Grocery|Quillfeather/);
});

test('target role pattern: plain sentences, so no form', async () => {
  assert.equal((await ask('generate-target-role-pattern')).format, undefined);
});

test('a reply that still can\'t be read keeps the old feedback and asks to try again', async () => {
  // The real reply that failed on December 28, 2026, about a made-up veteran.
  reply = fs.readFileSync(path.join(__dirname, 'unreadable-reply.txt'), 'utf8');
  await Mentee.updateOne({ id: 'vet' }, { 'roles.0.aiFeedback': { priorityAction: 'old' } });
  const res = await boss.request('POST', '/api/analyze-role', { menteeId: 'vet', roleId: 'r1', whatIDid: 'x', howIDidIt: 'y', impact: 'z' });
  assert.equal(res.status, 500);
  assert.match(res.data.error, /try again/);
  assert.equal((await Mentee.findOne({ id: 'vet' }).lean()).roles[0].aiFeedback.priorityAction, 'old');
});
