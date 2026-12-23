const mongoose = require('mongoose');

const apiUsageLogSchema = new mongoose.Schema({
  endpoint:    { type: String, required: true },
  menteeId:    { type: String, default: '' },
  mentorId:    { type: String, default: '' },
  model:       { type: String, required: true },
  inputTokens: { type: Number, required: true },
  outputTokens:{ type: Number, required: true },
  createdAt:   { type: Date, default: Date.now }
}, { timestamps: false });

// MongoDB deletes each row 400 days after it was written: a full year of costs,
// plus a month to compare it with.
apiUsageLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 400 * 24 * 60 * 60 });

module.exports = mongoose.model('ApiUsageLog', apiUsageLogSchema);
