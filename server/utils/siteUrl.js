// The address to put in front of links the server hands out: password-reset
// emails, a new veteran's profile link and weekly check-in emails.
//
// FRONTEND_URL is the production address in every Vercel environment, so a
// preview (the test region) must use its own address instead. Vercel tells each
// deployment its environment and address in VERCEL_ENV, VERCEL_BRANCH_URL and
// VERCEL_URL. These need "Enable access to System Environment Variables" to be
// on in the Vercel project settings.
//
// The request's Host header is deliberately not used. A caller can set it to
// anything, and a reset link built from it could send a token to another site.

function siteUrl(env = process.env) {
  if (env.VERCEL_ENV === 'preview') {
    // The branch address stays the same across pushes, so an emailed link keeps
    // working. VERCEL_URL covers a deployment made without a Git branch.
    const host = env.VERCEL_BRANCH_URL || env.VERCEL_URL;
    if (host) return `https://${host}`;
  }
  return env.FRONTEND_URL || 'http://localhost:5173';
}

module.exports = { siteUrl };
