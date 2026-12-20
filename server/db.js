// Database connection that recovers by itself (THE-183).
//
// The old start-up code tried to connect once. If that one try failed, during a
// brief outage at the database provider, every later request got the same saved
// failure until the server was replaced. Here, every API request first calls
// connectDb(). A failed try is not saved, so the next request tries again.
//
// Once a connection has worked, the MongoDB driver handles later outages by
// itself: it keeps the connection object and reconnects when the database
// returns. So only the first connection needs this help.

const mongoose = require('mongoose');

// How long one connection attempt may take before the request gets a 503.
// The driver's default is 30 seconds, which is a long time to stare at a
// loading screen. The isolated tests set a shorter limit.
const CONNECT_TIMEOUT_MS = Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10000;

let connecting = null; // the attempt in progress, shared by requests that arrive during it
let connectedOnce = false; // after the first success, the driver handles reconnects

function isConnected() {
  return mongoose.connection.readyState === 1;
}

// Resolves when the database is connected. Rejects if this attempt fails; the
// next call starts a fresh attempt.
function connectDb() {
  // After the first success, don't call connect again during a later outage:
  // the driver is already reconnecting the same connection, and the session
  // store holds that connection. Requests during such an outage fail one by
  // one, with a plain message, until the driver is back.
  if (connectedOnce || isConnected()) return Promise.resolve();
  if (connecting) return connecting;

  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/career-compass';
  connecting = mongoose
    .connect(uri, { dbName: 'test', serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS })
    .then(() => { connectedOnce = true; })
    .catch((err) => {
      console.error('MongoDB connection attempt failed (the next request will try again):', err.message);
      throw err;
    })
    .finally(() => {
      connecting = null;
    });
  return connecting;
}

// Express middleware for every route that needs the database. While the
// database can't be reached, answer 503 with a plain message instead of
// passing internal error text to the browser.
function requireDb(req, res, next) {
  connectDb().then(
    () => next(),
    () => res.status(503).json({
      error: 'The app can\'t reach its database right now. Please try again in a moment.'
    })
  );
}

// The database the session store uses: the one named in MONGODB_URI's path,
// which is what connect-mongo used when it opened its own connection.
// Defaults to 'test', as the MongoDB driver does when the path names none.
function sessionDbName(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(uri || '');
  return match ? decodeURIComponent(match[1]) : 'test';
}

module.exports = { connectDb, requireDb, isConnected, sessionDbName };
