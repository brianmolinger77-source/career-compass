require('dotenv').config();
const express = require('express');
const cors = require('cors');
const session = require('express-session');
const { MongoStore } = require('connect-mongo');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const path = require('path');
const { connectDb, requireDb, sessionDbName } = require('./db');

require('./models/Mentor');
const menteeRoutes = require('./routes/mentee');
const mentorRoutes = require('./routes/mentor');
const aiRoutes = require('./routes/ai');
const checkInRoutes = require('./routes/checkIn');
const cronRoutes = require('./routes/cron');
const healthRoutes = require('./routes/health');
const { corsOptionsDelegate } = require('./utils/corsOptions');
const { errorHandler } = require('./utils/errorHandler');

const app = express();
const PORT = process.env.PORT || 3001;

// ── MongoDB connection ────────────────────────────────────────────────────────
const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/career-compass';
console.log('MONGODB_URI (first 20 chars):', mongoUri.slice(0, 20));

mongoose.connection.on('connected', () => console.log('MongoDB connected'));
mongoose.connection.on('disconnected', () => console.warn('MongoDB disconnected'));
mongoose.connection.on('error', (err) => console.error('MongoDB connection error:', err));

// Start connecting now so the first request is quick. If this attempt fails,
// each API request tries again (server/db.js, THE-183).
connectDb().catch(() => {});

// CORS: the server's own address, FRONTEND_URL and local development only.
// See server/utils/corsOptions.js.
app.use(cors(corsOptionsDelegate));

app.use(express.json());
app.use(cookieParser());

// ── Sessions (API only) ───────────────────────────────────────────────────────
// Sessions live in MongoDB, so they are set up only for /api, after requireDb
// has a working connection. Pages, images and scripts never touch the database,
// so they still load during a database outage (THE-183).
//
// The store is built on Mongoose's own connection the first time it is needed,
// rather than opening a second connection at start-up. connect-mongo saves the
// result of its first connection attempt, so a failed attempt used to break
// every later request until the server was replaced.
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) throw new Error('SESSION_SECRET environment variable is not set — server will not start');

let sessionMiddleware = null;
function sessions(req, res, next) {
  if (!sessionMiddleware) {
    const client = mongoose.connection.getClient();
    const dbName = sessionDbName(process.env.MONGODB_URI);
    sessionMiddleware = session({
      secret: SESSION_SECRET,
      store: MongoStore.create({
        client,
        dbName,
        // connect-mongo's own index step also saves its first result, so a
        // failure there would break every request. Create the index here instead.
        autoRemove: 'disabled'
      }),
      resave: false,
      saveUninitialized: false,
      cookie: {
        maxAge: 24 * 60 * 60 * 1000
      }
    });
    // Deletes expired sessions. Already present in production; harmless to repeat.
    client.db(dbName).collection('sessions')
      .createIndex({ expires: 1 }, { expireAfterSeconds: 0 })
      .catch((err) => console.error('Session expiry index not created:', err.message));
  }
  sessionMiddleware(req, res, next);
}

// Before sessions: it needs no login, and it answers for itself in an outage.
app.use('/api/health', healthRoutes);
app.use('/api', requireDb, sessions);

app.use('/api/mentee', menteeRoutes);
app.use('/api/mentor', mentorRoutes);
app.use('/api/check-in', checkInRoutes);
app.use('/api/cron', cronRoutes);
app.use('/api', aiRoutes);

// ── Global error handler ──────────────────────────────────────────────────────
app.use(errorHandler);

// ── Serve React frontend (must come after API routes) ─────────────────────────
// The vercel-build script compiles the client to client/dist before deployment.
// In local dev the Vite dev server handles the frontend separately via npm run dev.
const CLIENT_DIST = path.join(__dirname, '../client/dist');
app.use(express.static(CLIENT_DIST));
app.get('*', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Career Compass server running on http://localhost:${PORT}`);
});
