const mongoose = require('mongoose');

// How many AI requests were made in one day, by one veteran's record or by the
// whole app. The fixed _id (utils/aiCap.js) is what lets every running copy of
// the server share one count.
const aiCountSchema = new mongoose.Schema({
  _id:       { type: String },
  count:     { type: Number, default: 0 },
  createdAt: { type: Date }
}, { timestamps: false });

// A count is only used on its own day. MongoDB deletes it a few days later.
aiCountSchema.index({ createdAt: 1 }, { expireAfterSeconds: 3 * 24 * 60 * 60 });

module.exports = mongoose.model('AiCount', aiCountSchema);
