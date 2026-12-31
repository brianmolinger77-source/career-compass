// Deep test: the Maya Chen end-to-end check, run against a Vercel preview in
// the test region (the staging database), never against production.
//
// Rebuilt December 20 from the route code at 7cfe4dc5. It replaces the old
// /tmp/maya-test.js, which lived on Brian's Mac and needed a password typed
// into a Terminal. GitHub Actions runs this file on every successful preview
// deployment (.github/workflows/deep-test.yml), with credentials from GitHub
// secrets.
//
// Settings (environment variables):
//   BASE_URL                          the preview's address (required)
//   VERCEL_AUTOMATION_BYPASS_SECRET   gets past Vercel's login on previews
//   STAGING_SUPERUSER_EMAIL, STAGING_SUPERUSER_PASSWORD
//   STAGING_MENTOR_EMAIL, STAGING_MENTOR_PASSWORD   (Sarah Chen, test region)
//   MAYA_PIN, TEST_PIN, DATE_TEST_PIN               (test-region PINs)
//   ONLY_LOCK=1 runs only group D. SKIP_LOCK=1 skips group D.
//
// Two locks keep it off production:
//   1. BASE_URL must be an https address on this Vercel team's preview
//      domain. The production domain is refused by name.
//   2. Before anything is written, the superuser's dashboard list must hold
//      exactly the three test-region personas. Production holds 15 mentees.
//
// Side effects, all in the test region: Maya Chen's AI output is rewritten,
// one job analysis is added, up to two target roles are saved, and Date Test's
// PIN lock is exercised and then cleared. Group C also tries to change three
// protected fields on Date Test and puts back any that a broken build lets by.

const PREVIEW_SUFFIX = '-brianmolinger77-7779s-projects.vercel.app';
const PRODUCTION_HOSTS = ['career-compass-five-eta.vercel.app'];
const TEST_REGION_MENTEES = ['date-test', 'maya-chen', 'test-mentee'];
const REQUEST_TIMEOUT_MS = 120000; // AI endpoints can take a minute

// ── Lock 1: the address ──────────────────────────────────────────────────────
// Returns an error message, or null when the address is allowed.
function checkBaseUrl(baseUrl) {
  if (!baseUrl) return 'BASE_URL is not set';
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return `BASE_URL is not a valid address: ${baseUrl}`;
  }
  const host = url.hostname.toLowerCase();
  if (PRODUCTION_HOSTS.includes(host)) return `Refusing the production address ${host}`;
  if (url.protocol !== 'https:') return `BASE_URL must use https: ${baseUrl}`;
  if (!host.endsWith(PREVIEW_SUFFIX) || host.length <= PREVIEW_SUFFIX.length) {
    return `BASE_URL must be a preview address ending in ${PREVIEW_SUFFIX}: ${host}`;
  }
  return null;
}

// ── Lock 2: the data ─────────────────────────────────────────────────────────
// Returns an error message, or null when the list is exactly the test region's.
function checkTestRegionList(list) {
  if (!Array.isArray(list)) return 'The dashboard list was not an array';
  const ids = list.map((m) => m && m.id).sort();
  if (ids.length !== TEST_REGION_MENTEES.length || ids.some((id, i) => id !== TEST_REGION_MENTEES[i])) {
    return `Expected exactly ${TEST_REGION_MENTEES.join(', ')}; found ${ids.length} mentee records`;
  }
  return null;
}

// Reports whether a key with this name appears anywhere in a JSON value.
function hasKeyDeep(value, keyName) {
  if (Array.isArray(value)) return value.some((v) => hasKeyDeep(v, keyName));
  if (value && typeof value === 'object') {
    return Object.keys(value).some((k) => k === keyName || hasKeyDeep(value[k], keyName));
  }
  return false;
}

// A different 6-digit PIN: the same digits with the last one changed.
function wrongPinFor(pin) {
  const last = Number(pin[5]);
  return pin.slice(0, 5) + String((last + 1) % 10);
}

// ── HTTP client: one per "browser", each with its own session cookie ─────────
function makeClient(baseUrl, bypassSecret, label) {
  let cookie = '';
  async function request(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (bypassSecret) headers['x-vercel-protection-bypass'] = bypassSecret;
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    const sessionCookie = setCookies.find((c) => c.startsWith('connect.sid='));
    if (sessionCookie) cookie = sessionCookie.split(';')[0];
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  return { label, request };
}

// ── Check bookkeeping ────────────────────────────────────────────────────────
const results = [];
let current = '';

async function check(name, fn) {
  current = name;
  console.log(`... ${name}`);
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (err) {
    results.push({ name, ok: false, why: err.message });
    console.log(`FAIL ${name}: ${err.message}`);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectStatus(res, status) {
  expect(res.status === status, `expected HTTP ${status}, got ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`);
}

function expectNoPrivateFields(res) {
  expect(!hasKeyDeep(res.data, 'pin'), 'response carries a pin field');
  expect(!hasKeyDeep(res.data, 'mentorNotes'), 'response carries a mentorNotes field');
}

function expectKeys(data, keys) {
  for (const k of keys) expect(data && Object.prototype.hasOwnProperty.call(data, k), `missing key "${k}"`);
}

// ── The run ──────────────────────────────────────────────────────────────────
async function main() {
  // Copy the settings with surrounding spaces and line breaks removed, since a
  // value pasted into GitHub's secret form can carry a trailing newline.
  const env = {};
  for (const [k, v] of Object.entries(process.env)) env[k] = typeof v === 'string' ? v.trim() : v;
  const baseUrl = (env.BASE_URL || '').replace(/\/+$/, '');
  const addressError = checkBaseUrl(baseUrl);
  if (addressError) {
    console.error(`REFUSED: ${addressError}`);
    process.exit(2);
  }

  const required = [
    'STAGING_SUPERUSER_EMAIL', 'STAGING_SUPERUSER_PASSWORD',
    'STAGING_MENTOR_EMAIL', 'STAGING_MENTOR_PASSWORD',
    'MAYA_PIN', 'TEST_PIN', 'DATE_TEST_PIN'
  ];
  const missing = required.filter((k) => !env[k]);
  if (missing.length) {
    console.error(`REFUSED: missing settings: ${missing.join(', ')}`);
    process.exit(2);
  }
  for (const k of ['MAYA_PIN', 'TEST_PIN', 'DATE_TEST_PIN']) {
    if (!/^\d{6}$/.test(env[k])) {
      console.error(`REFUSED: ${k} must be 6 digits`);
      process.exit(2);
    }
  }

  const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
  const onlyLock = env.ONLY_LOCK === '1';
  const skipLock = env.SKIP_LOCK === '1';
  const client = (label) => makeClient(baseUrl, bypass, label);
  console.log(`Deep test against ${baseUrl}${bypass ? ' (bypass header on)' : ' (no bypass header)'}`);

  // Warm-up: a fresh preview may need a moment. Not a check.
  const probe = client('probe');
  for (let i = 1; i <= 3; i++) {
    const r = await probe.request('GET', '/api/mentor/check').catch((e) => ({ status: 0, data: e.message }));
    console.log(`warm-up ${i}: HTTP ${r.status}`);
    if (r.status === 200) break;
    if (r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400)) {
      console.error('REFUSED: the preview answered with Vercel login. Check VERCEL_AUTOMATION_BYPASS_SECRET.');
      process.exit(2);
    }
    await new Promise((r2) => setTimeout(r2, 5000));
  }

  // Superuser login: tried once only, so wrong secrets can never lock the account.
  const su = client('superuser');
  const login = await su.request('POST', '/api/mentor/login', { email: env.STAGING_SUPERUSER_EMAIL, password: env.STAGING_SUPERUSER_PASSWORD });
  if (login.status !== 200 || !login.data || login.data.role !== 'superuser') {
    console.error(`REFUSED: superuser login failed (HTTP ${login.status}). Not retrying, so the account can't lock.`);
    process.exit(2);
  }

  // Lock 2: prove this is the test region before any write.
  const list = await su.request('GET', '/api/mentor/mentees');
  const dataError = list.status === 200 ? checkTestRegionList(list.data) : `dashboard list returned HTTP ${list.status}`;
  if (dataError) {
    console.error(`REFUSED: this does not look like the test region. ${dataError}`);
    process.exit(2);
  }
  console.log('Test region confirmed: exactly the three test personas.');

  if (!onlyLock) {
    await groupA(env, client, su);
    await groupB(su);
    await groupC(env, client, su);
  }
  if (!skipLock) await groupD(env, client, su);

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(`RESULT: ${results.length - failed.length} of ${results.length} checks passed`);
  for (const f of failed) console.log(`  FAILED: ${f.name}: ${f.why}`);
  process.exit(failed.length ? 1 : 0);
}

// ── Group A: profile, PIN gate and ownership ─────────────────────────────────
async function groupA(env, client, su) {
  await check('A1 superuser reads maya-chen through the mentor route, with no pin', async () => {
    const r = await su.request('GET', '/api/mentor/mentee/maya-chen');
    expectStatus(r, 200);
    expect(Array.isArray(r.data.roles) && r.data.roles.length >= 1, 'no roles on maya-chen');
    expect(!hasKeyDeep(r.data, 'pin'), 'response carries a pin field');
  });

  await check('A2 a visitor with no session gets only the two-field stub', async () => {
    const r = await client('anon').request('GET', '/api/mentee/maya-chen');
    expectStatus(r, 200);
    expect(JSON.stringify(r.data) === JSON.stringify({ id: 'maya-chen', requiresPin: true }), `unexpected body ${JSON.stringify(r.data)}`);
    expect(/no-store/.test(r.headers.get('cache-control') || ''), 'missing Cache-Control no-store');
  });

  const maya = client('maya');
  await check('A3 a wrong PIN is refused with tries left', async () => {
    const r = await maya.request('POST', '/api/mentee/maya-chen/verify-pin', { pin: wrongPinFor(env.MAYA_PIN) });
    expectStatus(r, 200);
    expect(r.data.verified === false && typeof r.data.triesLeft === 'number', `unexpected body ${JSON.stringify(r.data)}`);
  });

  await check('A4 the right PIN verifies, and the full record carries no pin or mentorNotes', async () => {
    const v = await maya.request('POST', '/api/mentee/maya-chen/verify-pin', { pin: env.MAYA_PIN });
    expectStatus(v, 200);
    expect(v.data.verified === true, 'PIN did not verify');
    const r = await maya.request('GET', '/api/mentee/maya-chen');
    expectStatus(r, 200);
    expect(Array.isArray(r.data.roles), 'full record not returned');
    expectNoPrivateFields(r);
  });

  await check('A5 an AI call with no session gets 401', async () => {
    const r = await client('anon2').request('POST', '/api/analyze-role', { menteeId: 'maya-chen', roleId: 'role-maya-1' });
    expectStatus(r, 401);
  });

  const alex = client('test-mentee');
  await check('A6 a verified test-mentee session sees only the stub on maya-chen', async () => {
    const v = await alex.request('POST', '/api/mentee/test-mentee/verify-pin', { pin: env.TEST_PIN });
    expect(v.status === 200 && v.data.verified === true, `test-mentee PIN did not verify (HTTP ${v.status})`);
    const r = await alex.request('GET', '/api/mentee/maya-chen');
    expectStatus(r, 200);
    expect(r.data.requiresPin === true && !r.data.roles, 'test-mentee saw more than the stub');
  });

  await check('A7 a verified test-mentee session gets 403 on a maya-chen role PATCH', async () => {
    const r = await alex.request('PATCH', '/api/mentee/maya-chen/roles/role-maya-1', { title: 'should not save' });
    expectStatus(r, 403);
  });

  const sarah = client('sarah');
  await check('A8 the second mentor (Sarah Chen) logs in', async () => {
    const r = await sarah.request('POST', '/api/mentor/login', { email: env.STAGING_MENTOR_EMAIL, password: env.STAGING_MENTOR_PASSWORD });
    expectStatus(r, 200);
    expect(r.data.role === 'mentor', `unexpected role ${r.data && r.data.role}`);
  });

  await check('A9 Sarah sees only the stub on maya-chen', async () => {
    const r = await sarah.request('GET', '/api/mentee/maya-chen');
    expectStatus(r, 200);
    expect(r.data.requiresPin === true && !r.data.roles, 'Sarah saw more than the stub');
  });

  await check('A10 Sarah gets 403 on an AI call for maya-chen', async () => {
    const r = await sarah.request('POST', '/api/analyze-psa', { menteeId: 'maya-chen' });
    expectStatus(r, 403);
  });

  await check('A11 Sarah gets 403 on the mentor route for maya-chen', async () => {
    const r = await sarah.request('GET', '/api/mentor/mentee/maya-chen');
    expectStatus(r, 403);
  });

  await check('A12 Sarah gets 403 setting Date Test\'s PIN', async () => {
    const r = await sarah.request('PUT', '/api/mentor/mentee/date-test/pin', { pin: env.DATE_TEST_PIN });
    expectStatus(r, 403);
  });
}

// ── Group B: the 10 AI endpoints, in dependency order, as the superuser ──────
async function groupB(su) {
  const ai = async (name, path, body, keys, extra) => {
    await check(name, async () => {
      const r = await su.request('POST', path, body);
      expectStatus(r, 200);
      expectKeys(r.data, keys);
      expectNoPrivateFields(r);
      if (extra) extra(r.data);
    });
  };

  await ai('B1 analyze-role', '/api/analyze-role', { menteeId: 'maya-chen', roleId: 'role-maya-1' }, ['feedback', 'mentee']);
  await ai('B2 generate-narrative', '/api/generate-narrative', { menteeId: 'maya-chen' },
    ['narrative', 'themes', 'narrativeStrength', 'refinementNote', 'mentee'],
    (d) => {
      expect(typeof d.narrative === 'string' && d.narrative.trim().length > 0, 'empty narrative');
      expect(Array.isArray(d.themes), 'themes is not a list');
    });
  await ai('B3 analyze-psa', '/api/analyze-psa', { menteeId: 'maya-chen' }, ['analysis', 'mentee']);
  // The veteran's own list of skills, which generating must not change.
  const pickedBefore = (await su.request('GET', '/api/mentor/mentee/maya-chen')).data?.resumeCompetencies;
  await ai('B4 generate-resume-bullets', '/api/generate-resume-bullets', { menteeId: 'maya-chen' },
    ['roleBullets', 'resumeSummary', 'resumeGeneratedAt', 'mentee'],
    (d) => {
      expect(d.roleBullets && typeof d.roleBullets === 'object', 'roleBullets is not an object');
      const all = Object.values(d.roleBullets).flat();
      expect(all.length > 0, 'no bullets');
      expect(all.every((b) => typeof b === 'string' && b.trim().length > 0), 'an empty bullet');
      const { resumeCompetencySuggestions: suggested, resumeCompetencies: picked } = d.mentee;
      expect(Array.isArray(suggested) && suggested.length > 0, 'no suggested skill passed the check');
      expect(suggested.every((s) => s.skill && s.quote), 'a suggested skill has no proof');
      expect(JSON.stringify(picked) === JSON.stringify(pickedBefore), 'the AI changed the veteran\'s own list of skills');
    });
  await ai('B5 regenerate-summary', '/api/regenerate-summary', { menteeId: 'maya-chen' }, ['resumeSummary', 'mentee']);
  const listKeys = ['aligns', 'differences', 'unknowns', 'conflicts'];
  await ai('B6 evaluate-job-posting', '/api/evaluate-job-posting', {
    menteeId: 'maya-chen',
    jobPostingText: 'IT Project Coordinator. Coordinate infrastructure upgrades across three sites, track schedules and budgets, and keep stakeholders informed. 3+ years of technical experience. Up to 10% travel. Path to Project Manager.'
  }, ['analysisId', 'jobTitle', ...listKeys, 'mentee'],
    (d) => listKeys.forEach((k) => expect(Array.isArray(d[k]), `${k} is not a list`)));
  await ai('B7 analyze-target-role (first title)', '/api/analyze-target-role',
    { menteeId: 'maya-chen', jobTitle: 'IT Project Coordinator', companyOrIndustry: 'Healthcare' },
    ['roleId', 'updated', ...listKeys, 'mentee']);
  await ai('B8 analyze-target-role (second title)', '/api/analyze-target-role',
    { menteeId: 'maya-chen', jobTitle: 'Network Operations Supervisor', companyOrIndustry: 'Telecommunications' },
    ['roleId', 'updated', ...listKeys, 'mentee']);
  await ai('B9 generate-target-role-pattern', '/api/generate-target-role-pattern', { menteeId: 'maya-chen' }, ['pattern', 'mentee']);
  await ai('B10 generate-session-prep', '/api/generate-session-prep', { menteeId: 'maya-chen' }, ['agenda', 'mentee']);
  await ai('B11 analyze-readiness, with no score anywhere', '/api/analyze-readiness', { menteeId: 'maya-chen' }, ['analysis', 'mentee'],
    (d) => expect(!hasKeyDeep(d, 'score'), 'a "score" key appears in the readiness response'));
}

// ── Group C: logs, the role PATCH, and what each route exposes ───────────────
async function groupC(env, client, su) {
  await check('C1 superuser reads the error log', async () => {
    const r = await su.request('GET', '/api/mentor/errors?limit=5');
    expectStatus(r, 200);
    expectKeys(r.data, ['summary', 'errors']);
  });

  await check('C2 a no-op role PATCH saves and reads back unchanged', async () => {
    const before = await su.request('GET', '/api/mentor/mentee/maya-chen');
    expectStatus(before, 200);
    const role = before.data.roles.find((x) => x.id === 'role-maya-1');
    expect(role, 'role-maya-1 not found');
    const r = await su.request('PATCH', '/api/mentee/maya-chen/roles/role-maya-1', { title: role.title });
    expectStatus(r, 200);
    const after = await su.request('GET', '/api/mentor/mentee/maya-chen');
    const again = after.data.roles.find((x) => x.id === 'role-maya-1');
    expect(again && again.title === role.title, 'title changed');
    expect(after.data.roles.length === before.data.roles.length, 'role count changed');
  });

  await check('C3 a veteran session\'s responses never carry pin or mentorNotes', async () => {
    const maya = client('maya-leak');
    const v = await maya.request('POST', '/api/mentee/maya-chen/verify-pin', { pin: env.MAYA_PIN });
    expect(v.status === 200 && v.data.verified === true, 'Maya PIN did not verify');
    const g = await maya.request('GET', '/api/mentee/maya-chen');
    expectStatus(g, 200);
    expectNoPrivateFields(g);
    const role = g.data.roles.find((x) => x.id === 'role-maya-1');
    const p = await maya.request('PATCH', '/api/mentee/maya-chen/roles/role-maya-1', { title: role.title });
    expectStatus(p, 200);
    expectNoPrivateFields(p);
    const d = await maya.request('DELETE', '/api/mentee/maya-chen/target-roles/no-such-target-role');
    expectStatus(d, 200);
    expectNoPrivateFields(d);
  });

  await check('C4 the dashboard list still returns pin and mentorNotes to the superuser', async () => {
    const r = await su.request('GET', '/api/mentor/mentees');
    expectStatus(r, 200);
    const m = r.data.find((x) => x.id === 'maya-chen');
    expect(m && Object.prototype.hasOwnProperty.call(m, 'pin'), 'pin missing from the dashboard list');
    expect(Object.prototype.hasOwnProperty.call(m, 'mentorNotes'), 'mentorNotes missing from the dashboard list');
  });

  await check('C4b links the server hands out point at a preview, not the live site', async () => {
    const r = await su.request('GET', '/api/mentor/link-address');
    expectStatus(r, 200);
    const why = checkBaseUrl(r.data.address);
    expect(!why, `emailed links would go to the wrong place. ${why}`);
  });

  // Never sends the real secret, so this can't start a run.
  await check('C4c the daily check-in job refuses a call without the right secret', async () => {
    expectStatus(await client('cron').request('GET', '/api/cron/check-ins'), 401);
    expectStatus(await su.request('GET', '/api/cron/check-ins'), 401);
  });

  // A veteran's save may change only what the screens save (THE-166). Uses Date
  // Test, and puts back anything an unprotected build let through. Failure
  // messages name fields only: a response body could hold the PIN.
  const vet = client('date-test-veteran');
  const URL_DT = '/api/mentee/date-test';
  await check('C5 a veteran session can still save an ordinary field', async () => {
    const reset = await su.request('PUT', '/api/mentor/mentee/date-test/pin', { pin: env.DATE_TEST_PIN });
    expect(reset.status === 200, `PIN reset returned HTTP ${reset.status}`);
    const v = await vet.request('POST', `${URL_DT}/verify-pin`, { pin: env.DATE_TEST_PIN });
    expect(v.status === 200 && v.data.verified === true, 'Date Test PIN did not verify');
    const g = await vet.request('GET', URL_DT);
    const r = await vet.request('PUT', URL_DT, { careerThread: g.data.careerThread || '' });
    expect(r.status === 200, `expected HTTP 200, got ${r.status}`);
  });

  const readDateTest = async () => {
    const l = await su.request('GET', '/api/mentor/mentees');
    expect(l.status === 200, `dashboard list returned HTTP ${l.status}`);
    return l.data.find((m) => m.id === 'date-test');
  };
  const plants = {
    pin: wrongPinFor(env.DATE_TEST_PIN),
    mentorNotes: 'planted by the deep test',
    readinessAnalysis: { planted: 'by the deep test' }
  };
  const restore = {
    pin: () => su.request('PUT', '/api/mentor/mentee/date-test/pin', { pin: env.DATE_TEST_PIN }),
    mentorNotes: (old) => su.request('PATCH', `${URL_DT}/mentor-notes`, { mentorNotes: old || '' }),
    readinessAnalysis: (old) => su.request('PUT', URL_DT, { readinessAnalysis: old || null })
  };
  for (const [i, field] of Object.keys(plants).entries()) {
    await check(`C${6 + i} a veteran session cannot change ${field}`, async () => {
      const before = await readDateTest();
      const r = await vet.request('PUT', URL_DT, { [field]: plants[field] });
      const after = await readDateTest();
      const changed = JSON.stringify(after[field] ?? null) !== JSON.stringify(before[field] ?? null);
      if (changed) {
        const undo = await restore[field](before[field]);
        console.log(`cleanup: ${field} put back (HTTP ${undo.status})`);
      }
      expect(!changed, `the veteran's request changed ${field} (HTTP ${r.status})`);
      expect(r.status === 400, `expected HTTP 400, got ${r.status}`);
    });
  }
}

// ── Group D: the PIN attempt limit, on Date Test (no AI calls) ───────────────
async function groupD(env, client, su) {
  const PIN = env.DATE_TEST_PIN;
  const WRONG = wrongPinFor(PIN);
  const path = '/api/mentee/date-test/verify-pin';
  const resetPin = () => su.request('PUT', '/api/mentor/mentee/date-test/pin', { pin: PIN });

  try {
    await check('D0 clean start: the owning mentor resets Date Test\'s PIN', async () => {
      expectStatus(await resetPin(), 200);
    });

    const g = client('guesser');
    await check('D1 five wrong tries count down, and the 5th locks for 15 minutes', async () => {
      const seen = [];
      for (let i = 1; i <= 5; i++) seen.push(await g.request('POST', path, { pin: WRONG }));
      expect(seen[0].status === 200 && seen[0].data.triesLeft === 4, `try 1: ${JSON.stringify(seen[0].data)}`);
      expect(seen[2].status === 200 && seen[2].data.triesLeft === 2, `try 3: ${JSON.stringify(seen[2].data)}`);
      expect(seen[4].status === 429 && seen[4].data.locked === true && seen[4].data.minutesLeft === 15, `try 5: HTTP ${seen[4].status} ${JSON.stringify(seen[4].data)}`);
    });

    await check('D2 a 6th try is refused with 429', async () => {
      const r = await g.request('POST', path, { pin: WRONG });
      expectStatus(r, 429);
    });

    await check('D3 even the right PIN is refused while locked', async () => {
      const r = await g.request('POST', path, { pin: PIN });
      expectStatus(r, 429);
      expect(r.data.verified === false, 'verified while locked');
    });

    await check('D4 a fresh session still sees only the stub', async () => {
      const r = await client('fresh').request('GET', '/api/mentee/date-test');
      expectStatus(r, 200);
      expect(r.data.requiresPin === true && !r.data.roles, 'more than the stub');
    });

    await check('D5 the mentor\'s PIN reset clears the lock, and the right PIN then works', async () => {
      expectStatus(await resetPin(), 200);
      const r = await client('after-reset').request('POST', path, { pin: PIN });
      expectStatus(r, 200);
      expect(r.data.verified === true, 'right PIN did not verify after reset');
    });

    await check('D6 a burst of 12 parallel wrong guesses stays capped', async () => {
      expectStatus(await resetPin(), 200);
      const b = client('burst');
      const all = await Promise.all(Array.from({ length: 12 }, () => b.request('POST', path, { pin: WRONG })));
      const notLocked = all.filter((r) => r.status === 200);
      expect(all.every((r) => r.status === 200 || r.status === 429), `unexpected status ${all.map((r) => r.status).join(',')}`);
      expect(notLocked.length <= 4, `${notLocked.length} guesses were compared; the limit allows 4 before the lock`);
      expect(!all.some((r) => r.data && r.data.verified === true), 'a wrong guess verified');
      const after = await b.request('POST', path, { pin: PIN });
      expectStatus(after, 429);
    });

    await check('D7 an empty PIN gets 400', async () => {
      expectStatus(await client('empty').request('POST', path, { pin: '' }), 400);
    });

    await check('D8 a 5-digit PIN gets 400 and never verifies', async () => {
      const r = await client('short').request('POST', path, { pin: PIN.slice(0, 5) });
      expectStatus(r, 400);
    });
  } finally {
    // Cleanup: always leave Date Test unlocked with its test-region PIN.
    const r = await resetPin().catch((e) => ({ status: 0, data: e.message }));
    console.log(`cleanup: Date Test PIN reset and lock cleared (HTTP ${r.status})`);
  }
}

module.exports = { makeClient, checkBaseUrl, checkTestRegionList, hasKeyDeep, wrongPinFor };

if (require.main === module) {
  main().catch((err) => {
    console.error(`Deep test crashed during "${current}": ${err.stack || err.message}`);
    process.exit(1);
  });
}
