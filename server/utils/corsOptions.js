// Decides which browser origins may call this server (CORS).
//
// Two kinds of origin are allowed:
//   1. The server's own address. A page served from this host calling this
//      same host is not a cross-site request at all, so it is always allowed.
//      This is what makes Vercel preview and per-deployment addresses work
//      without listing each one by name.
//   2. A short fixed list: FRONTEND_URL and the two local development
//      addresses (the Vite dev server calls the API on another port).
//
// Requests with no Origin header (scripts, curl, the deep test, same-origin
// GETs) are allowed, as before. Every other origin is refused with an error,
// as before, so the global error handler answers 500 and the route never runs.

function allowedListedOrigins() {
  return [
    process.env.FRONTEND_URL,
    'http://localhost:5173',
    'http://localhost:3001'
  ].filter(Boolean);
}

// True when the Origin header names the same host the request was sent to.
// Compares the full host (name and port). The browser sets both headers and a
// page on another site cannot make them match, so this cannot be used to let
// an outside site in.
function isSameOrigin(origin, host) {
  if (!origin || !host) return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  return parsed.host.toLowerCase() === String(host).toLowerCase();
}

function isAllowedOrigin(origin, host) {
  if (!origin) return true;
  if (allowedListedOrigins().includes(origin)) return true;
  return isSameOrigin(origin, host);
}

// The form the cors package calls once per request, with the request itself,
// so the rule can see which host was asked for.
function corsOptionsDelegate(req, callback) {
  const origin = req.headers.origin;
  if (isAllowedOrigin(origin, req.headers.host)) {
    callback(null, { origin: true, credentials: true });
  } else {
    const err = new Error('Not allowed by CORS');
    err.status = 403; // Marks it as a refused request, not a fault (errorHandler.js).
    callback(err);
  }
}

module.exports = { corsOptionsDelegate, isAllowedOrigin, isSameOrigin };
