const mongoose = require('mongoose');

// Weekly check-ins (THE-188). Both records are kept apart from the mentee
// document on purpose: the generic PUT /api/mentee/:id can't change them, and
// no response that returns a mentee document can carry them.

// One per veteran: whether check-ins are on, and how far along they are.
const checkInPlanSchema = new mongoose.Schema({
  menteeId:   { type: String, required: true, unique: true },
  active:     { type: Boolean, default: false },
  startedAt:  { type: Date, default: null },
  weeksSent:  { type: Number, default: 0 },
  lastSentAt: { type: Date, default: null },
  stoppedAt:  { type: Date, default: null },
  // 'veteran' means they opted out. A mentor can't switch that back on.
  stoppedBy:  { type: String, enum: ['', 'mentor', 'veteran', 'finished'], default: '' }
});

// One per form link. Only the hash of the link's token is stored, so a copy of
// the database can't be used to open a form.
const checkInFormSchema = new mongoose.Schema({
  menteeId:    { type: String, required: true, index: true },
  week:        { type: Number, required: true },
  tokenHash:   { type: String, required: true, unique: true },
  createdAt:   { type: Date, required: true },
  expiresAt:   { type: Date, required: true },
  submittedAt: { type: Date, default: null },
  answers: {
    type: [new mongoose.Schema({
      question: { type: String },
      answer:   { type: String }
    }, { _id: false })],
    default: []
  }
});

// One per mentor: when their last weekly summary went out.
const checkInSummarySchema = new mongoose.Schema({
  mentorId:   { type: String, required: true, unique: true },
  lastSentAt: { type: Date, default: null }
});

module.exports = {
  CheckInSummary: mongoose.model('CheckInSummary', checkInSummarySchema),
  CheckInPlan: mongoose.model('CheckInPlan', checkInPlanSchema),
  CheckInForm: mongoose.model('CheckInForm', checkInFormSchema)
};
