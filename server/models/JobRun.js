const mongoose = require('mongoose');

// When each scheduled job last finished. One row per job, named by its _id.
const jobRunSchema = new mongoose.Schema({
  _id:        { type: String },
  finishedAt: { type: Date, required: true }
}, { timestamps: false });

module.exports = mongoose.model('JobRun', jobRunSchema);
