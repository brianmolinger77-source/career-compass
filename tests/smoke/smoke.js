// Production smoke check: a quick, read-only look at the live site after each
// deploy. Stage 5 of the safety-net ticket.
//
// GitHub Actions runs this after Vercel reports a finished deployment
// (.github/workflows/smoke.yml):
//   - Production: against the production domain, with no secrets at all.
//   - Preview: against the preview's own address, with the Vercel bypass
//     header. This is how the check itself is proven to fail on a planted
//     break before it is trusted on production.
//
// It only ever sends GET requests and never logs in, so it cannot change any
// data. Four checks:
//   S1  the app's page loads (HTML with the React root)
//   S2  an unknown mentee returns 404
//   S3  a profile read without a session returns only the two-field PIN stub,
//       marked private and not cacheable
//   S4  the mentor dashboard list without a login returns 401, not data
//
// Settings (environment variables):
//   BASE_URL                          the address to check (required)
//   VERCEL_AUTOMATION_BYPASS_SECRET   only for previews
// Exit codes: 2 when refused before checking, 1 when any check fails.

const PRODUCTION_HOSTS = ['career-compass-five-eta.vercel.app'];
const PREVIEW_SUFFIX = '-brianmolinger77-7779s-projects.vercel.app';
const STUB_MENTEE = 'test-mentee'; // Alex Rivera, a test account in both databases
const MISSING_MENTEE = 'smoke-check-no-such-mentee';
const REQUEST_TIMEOUT_MS = 30000;

// Only the production domain or this team's previews, and only https.
// Returns an error message, or null when the address is allowed.
function checkSmokeUrl(baseUrl) {
  if (!baseUrl) return 'BASE_URL is not set';
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return `BASE_URL is not a valid address: ${baseUrl}`;
  }
  if (url.protocol !== 'https:') return `BASE_URL must use https: ${baseUrl}`;
  const host = url.hostname.toLowerCase();
  if (PRODUCTION_HOSTS.includes(host)) return null;
  if (host.endsWith(PREVIEW_SUFFIX) && host.length > PREVIEW_SUFFIX.length) return null;
  return `BASE_URL must be the production domain or a preview on this team: ${host}`;
}

// Each check takes a response { status, data, headers } and returns an error
// message, or null when it passes.

function checkShell(res) {
  if (res.status !== 200) return `expected HTTP 200, got ${res.status}`;
  if (typeof res.data !== 'string' || !res.data.includes('id="root"')) return 'the page is not the app (no id="root")';
  return null;
}

function checkMissing(res) {
  if (res.status !== 404) return `expected HTTP 404, got ${res.status}`;
  return null;
}

function checkStub(res, id) {
  if (res.status !== 200) return `expected HTTP 200, got ${res.status}`;
  const d = res.data;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'the response is not a JSON object';
  const keys = Object.keys(d).sort();
  if (keys.length !== 2 || keys[0] !== 'id' || keys[1] !== 'requiresPin') {
    return `expected only id and requiresPin, got ${keys.length} keys: ${keys.slice(0, 10).join(', ')}`;
  }
  if (d.id !== id) return `expected id ${id}, got ${d.id}`;
  if (d.requiresPin !== true) return 'requiresPin is not true';
  const cc = (res.headers && res.headers.get ? res.headers.get('cache-control') : '') || '';
  if (!/no-store/i.test(cc) || !/private/i.test(cc)) return `Cache-Control should be private, no-store; got "${cc}"`;
  return null;
}

function checkNoSession(res) {
  if (res.status !== 401) return `expected HTTP 401, got ${res.status}`;
  if (Array.isArray(res.data)) return 'the response carries a list';
  return null;
}

async function get(baseUrl, path, bypass) {
  const headers = {};
  if (bypass) headers['x-vercel-protection-bypass'] = bypass;
  const res = await fetch(baseUrl + path, {
    method: 'GET',
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const text = await res.text();
  let data = text;
  if ((res.headers.get('content-type') || '').includes('application/json')) {
    try { data = JSON.parse(text); } catch { /* keep the text */ }
  }
  return { status: res.status, data, headers: res.headers };
}

async function main() {
  const baseUrl = (process.env.BASE_URL || '').trim().replace(/\/+$/, '');
  const bypass = (process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '').trim();
  const refused = checkSmokeUrl(baseUrl);
  if (refused) {
    console.error(`REFUSED: ${refused}`);
    process.exit(2);
  }
  const isProduction = PRODUCTION_HOSTS.includes(new URL(baseUrl).hostname.toLowerCase());
  if (isProduction && bypass) {
    console.error('REFUSED: production needs no bypass secret; it must not be sent there.');
    process.exit(2);
  }
  console.log(`Smoke check against ${baseUrl} (${isProduction ? 'production' : 'preview'})`);

  // Warm-up: a fresh deployment may cold-start. Not a check.
  for (let i = 1; i <= 3; i++) {
    const r = await get(baseUrl, '/api/mentor/check', bypass).catch((e) => ({ status: 0, data: e.message }));
    console.log(`warm-up ${i}: HTTP ${r.status}`);
    if (r.status > 0 && r.status < 500) break;
    await new Promise((done) => setTimeout(done, 5000));
  }

  const checks = [
    ['S1 the app page loads', () => get(baseUrl, '/', bypass).then(checkShell)],
    ['S2 an unknown mentee returns 404', () => get(baseUrl, `/api/mentee/${MISSING_MENTEE}`, bypass).then(checkMissing)],
    ['S3 a profile read without a session is only the PIN stub', () => get(baseUrl, `/api/mentee/${STUB_MENTEE}`, bypass).then((r) => checkStub(r, STUB_MENTEE))],
    ['S4 the mentor list without a login is 401', () => get(baseUrl, '/api/mentor/mentees', bypass).then(checkNoSession)]
  ];

  let failed = 0;
  for (const [name, run] of checks) {
    const why = await run().catch((e) => `request failed: ${e.message}`);
    if (why) {
      failed++;
      console.log(`FAIL ${name}: ${why}`);
    } else {
      console.log(`PASS ${name}`);
    }
  }
  console.log(`\n${checks.length - failed} of ${checks.length} passed`);
  process.exit(failed ? 1 : 0);
}

module.exports = { checkSmokeUrl, checkShell, checkMissing, checkStub, checkNoSession };

if (require.main === module) main();
