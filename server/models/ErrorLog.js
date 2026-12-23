const mongoose = require('mongoose');

const errorLogSchema = new mongoose.Schema({
  route:        { type: String, required: true },
  method:       { type: String, required: true },
  errorMessage: { type: String, required: true },
  stackExcerpt: { type: String, default: '' },
  menteeId:     { type: String, default: '' },
  severity:     { type: String, enum: ['critical', 'error', 'notice'], default: 'error' },
  createdAt:    { type: Date, default: Date.now }
}, { timestamps: false });

// MongoDB deletes each row 90 days after it was written.
errorLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

module.exports = mongoose.model('ErrorLog', errorLogSchema);
