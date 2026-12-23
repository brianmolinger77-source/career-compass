const mongoose = require('mongoose');
const { logError } = require('./errorLog');

// Last stop for an error no route caught. The detail goes to the logs, not to
// the browser.
async function errorHandler(err, req, res, next) {
  const status = err.status || err.statusCode || 500;
  if (status < 500) {
    // The request was refused, such as a body that isn't valid JSON or a page
    // on another site. Not our fault, so no row and no alert. The error object
    // can hold the whole request body, so only its message type is printed.
    console.warn(`Request refused (${status}): ${err.type || err.name}`);
  } else {
    console.error('Global error:', err);
    // During a database outage a write would only keep the visitor waiting.
    if (mongoose.connection.readyState === 1) {
      // The first two parts of the address only. The rest can be a private
      // check-in link or a veteran's ID.
      const area = req.path.split('/').slice(0, 3).join('/');
      await logError(`${req.method} ${area} (unhandled)`, req.method, err, null, 'critical');
    }
  }
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Internal server error' });
}

module.exports = { errorHandler };
