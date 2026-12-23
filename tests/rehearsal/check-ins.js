// Rehearses the weekly check-in emails in the test region (THE-188). Each week
// it plays sends real emails to the test-region superuser's own address.
// GitHub Actions runs this by hand: .github/workflows/check-in-rehearsal.yml.
//
// Settings (environment variables):
//   BASE_URL   the preview's address
//   WEEKS      how many weeks to play, 1 to 7. The 7th closes the six weeks
//              and sends the last summary.
//   RESTART    "true" clears the last rehearsal and starts again at week 1
//   VERCEL_AUTOMATION_BYPASS_SECRET
//   STAGING_SUPERUSER_EMAIL, STAGING_SUPERUSER_PASSWORD
//
// It uses the deep test's two locks to stay off production.

const { makeClient, checkBaseUrl, checkTestRegionList } = require('../deep/deep-test');

async function main() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) env[k] = v.trim();
  const baseUrl = (env.BASE_URL || '').replace(/\/+$/, '');
  const addressError = checkBaseUrl(baseUrl);
  if (addressError) throw new Error(`REFUSED: ${addressError}`);
  const weeks = Number(env.WEEKS);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 7) throw new Error('REFUSED: WEEKS must be 1 to 7');

  // Tried once only, so a wrong password can never lock the account.
  const su = makeClient(baseUrl, env.VERCEL_AUTOMATION_BYPASS_SECRET, 'superuser');
  const login = await su.request('POST', '/api/mentor/login', { email: env.STAGING_SUPERUSER_EMAIL, password: env.STAGING_SUPERUSER_PASSWORD });
  if (login.status !== 200 || !login.data || login.data.role !== 'superuser') {
    throw new Error(`REFUSED: superuser login failed (HTTP ${login.status})`);
  }
  const list = await su.request('GET', '/api/mentor/mentees');
  const dataError = checkTestRegionList(list.data);
  if (dataError) throw new Error(`REFUSED: this does not look like the test region. ${dataError}`);

  for (let i = 0; i < weeks; i++) {
    const run = await su.request('POST', '/api/cron/check-ins/rehearse', { restart: i === 0 && env.RESTART === 'true' });
    console.log(`Week played: HTTP ${run.status} ${JSON.stringify(run.data)}`);
    if (run.status !== 200) throw new Error('Stopped: that week did not go through');
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
