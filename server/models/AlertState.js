const mongoose = require('mongoose');

// When the last alert email went out. One row, whose fixed _id is what lets
// only one of several errors at the same moment claim the email.
const alertStateSchema = new mongoose.Schema({
  _id:        { type: String },
  lastSentAt: { type: Date, default: null }
}, { timestamps: false });

module.exports = mongoose.model('AlertState', alertStateSchema);
