// One-off trial (not for merge): plays the made-up veteran in persona.js
// through every AI step, on the test region's Maya Chen record, then puts
// Maya's own entries back. Uses the deep test's two locks to stay off
// production. Prints each AI answer as one line of JSON.
const { makeClient, checkBaseUrl, checkTestRegionList } = require('../deep/deep-test');
const { MENTEES } = require('../seed/fixtures');
const P = require('./persona');

const ID = 'maya-chen';
const REC = `/api/mentee/${ID}`;
const INPUTS = ['roles', 'passions', 'strengths', 'aspirations', 'tableStakes', 'tableStakesTags', 'careerThread',
  'resumeBullets', 'resumeSkills', 'resumeCertifications', 'resumeEducation', 'savedJobPostingText', 'sessionPrepInput', 'sessionPrepNotes'];
const out = (step, data) => console.log(`TRIAL ${JSON.stringify({ step, data })}`);

async function main() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) env[k] = v.trim();
  const baseUrl = (env.BASE_URL || '').replace(/\/+$/, '');
  const bad = checkBaseUrl(baseUrl);
  if (bad) throw new Error(`REFUSED: ${bad}`);

  // Each login is tried once only, so a wrong secret can never lock an account.
  const su = makeClient(baseUrl, env.VERCEL_AUTOMATION_BYPASS_SECRET, 'superuser');
  const login = await su.request('POST', '/api/mentor/login', { email: env.STAGING_SUPERUSER_EMAIL, password: env.STAGING_SUPERUSER_PASSWORD });
  if (login.status !== 200) throw new Error(`REFUSED: superuser login HTTP ${login.status}`);
  const why = checkTestRegionList((await su.request('GET', '/api/mentor/mentees')).data);
  if (why) throw new Error(`REFUSED: not the test region. ${why}`);

  const vet = makeClient(baseUrl, env.VERCEL_AUTOMATION_BYPASS_SECRET, 'veteran');
  const pin = await vet.request('POST', `${REC}/verify-pin`, { pin: env.MAYA_PIN });
  if (!pin.data || pin.data.verified !== true) throw new Error('REFUSED: the PIN did not verify');

  const call = async (method, path, body) => {
    const r = await vet.request(method, path, body);
    if (r.status !== 200) throw new Error(`${method} ${path}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    return r.data;
  };
  const clearTargets = async () => {
    for (const t of (await call('GET', REC)).targetRoles || []) await call('DELETE', `${REC}/target-roles/${t.id}`);
  };
  let failures = 0;
  // A failed AI step is recorded and the trial carries on.
  const ai = async (step, path, body, pick) => {
    const start = Date.now();
    try {
      const d = await call('POST', `/api/${path}`, { menteeId: ID, ...body });
      out(step, { seconds: Math.round((Date.now() - start) / 1000), answer: pick(d) });
    } catch (err) {
      failures++;
      out(step, { seconds: Math.round((Date.now() - start) / 1000), failed: err.message });
    }
  };

  // Maya's own entries. The seed file stands in for any that are missing.
  const before = await call('GET', REC);
  const seed = MENTEES.find((m) => m.record.id === ID).record;
  if (!before.roles.some((r) => r.id === 'role-maya-1')) before.roles = seed.roles;
  const original = Object.fromEntries(INPUTS.map((k) => [k, before[k] ?? seed[k] ?? null]));

  try {
    // Maya's own longer roles first: the replies that failed in October.
    for (let n = 1; n <= 10; n++) await ai(`maya resume ${n}`, 'generate-resume-bullets', {}, (d) => ({ summary: d.resumeSummary, summaryFailed: d.summaryFailed, bullets: d.roleBullets }));

    const { sessionPrepInput, jobPostingText, targets, ...profile } = P;
    await call('PUT', REC, profile);
    await clearTargets();

    for (const r of P.roles) {
      await ai(`role ${r.id}`, 'analyze-role', { roleId: r.id, whatIDid: r.whatIDid, howIDidIt: r.howIDidIt, impact: r.impact }, (d) => d.feedback);
    }
    // The warehouse role: 6 of 8 replies could not be read before the fix.
    const w = P.roles[1];
    for (let n = 1; n <= 20; n++) await ai(`warehouse ${n}`, 'analyze-role', { roleId: w.id, whatIDid: w.whatIDid, howIDidIt: w.howIDidIt, impact: w.impact }, (d) => d.feedback);
    const story = (d) => ({ narrative: d.narrative, themes: d.themes, strength: d.narrativeStrength, note: d.refinementNote });
    for (const n of [1, 2, 3]) await ai(`story ${n}`, 'generate-narrative', {}, story);
    for (const n of [1, 2]) await ai(`psa ${n}`, 'analyze-psa', {}, (d) => d.analysis);
    for (const n of [1, 2, 3]) await ai(`resume ${n}`, 'generate-resume-bullets', {}, (d) => ({ summary: d.resumeSummary, bullets: d.roleBullets }));
    for (const n of [1, 2, 3]) await ai(`summary ${n}`, 'regenerate-summary', {}, (d) => d.resumeSummary);
    const buckets = (d) => ({ aligns: d.aligns, differences: d.differences, unknowns: d.unknowns, conflicts: d.conflicts });
    for (const n of [1, 2]) await ai(`job ${n}`, 'evaluate-job-posting', { jobPostingText }, buckets);
    for (const t of targets) await ai(`target ${t.jobTitle}`, 'analyze-target-role', t, buckets);
    for (const n of [1, 2]) await ai(`pattern ${n}`, 'generate-target-role-pattern', {}, (d) => d.pattern);
    for (const n of [1, 2]) await ai(`prep asked ${n}`, 'generate-session-prep', { sessionPrepInput }, (d) => d.agenda);
    for (const n of [1, 2]) await ai(`prep blank ${n}`, 'generate-session-prep', { sessionPrepInput: '' }, (d) => d.agenda);
    for (const n of [1, 2]) await ai(`stand ${n}`, 'analyze-readiness', {}, (d) => d.analysis);
    await call('PUT', REC, { resumeCertifications: [], resumeEducation: [] });
    await ai('stand, no certificates', 'analyze-readiness', {}, (d) => d.analysis);
  } finally {
    await clearTargets().catch((e) => console.log(`cleanup: target roles: ${e.message}`));
    await call('PUT', REC, original);
    const after = await call('GET', REC);
    const off = INPUTS.filter((k) => JSON.stringify(after[k] ?? null) !== JSON.stringify(original[k]));
    console.log(off.length ? `CLEANUP INCOMPLETE: ${off.join(', ')}` : 'cleanup: Maya Chen\'s entries are back as they were');
    if (off.length) process.exitCode = 1;
  }
  console.log(`DONE with ${failures} failed AI steps`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
