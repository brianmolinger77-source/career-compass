const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const Mentee = require('../models/Mentee');
const { logError } = require('../utils/errorLog');

// ── Middleware ───────────────────────────────────────────────────────────────
function requireMentor(req, res, next) {
  if (req.session && req.session.isMentor === true) {
    return next();
  }
  res.status(401).json({ error: 'Unauthorized — mentor login required' });
}
function requireMenteeOrMentor(req, res, next) {
  if (req.session && req.session.isMentor === true) return next();
  if (req.session && req.session.verifiedMenteeId) return next();
  res.status(401).json({ error: 'Unauthorized' });
}

function isMenteeAuthorized(mentee, req) {
  if (!req.session) return false;
  if (req.session.isMentor === true) {
    return req.session.role === 'superuser' || mentee.mentorId === req.session.mentorId;
  }
  return req.session.verifiedMenteeId === mentee.id;
}



// ── GET /api/mentee/:id ───────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }
    res.set('Cache-Control', 'private, no-store');
    if (!isMenteeAuthorized(mentee, req)) {
      return res.json({ id: mentee.id, requiresPin: true });
    }
    const data = mentee.toJSON();
    if (!req.session || !req.session.isMentor) {
      delete data.mentorNotes;
    }
    delete data.pin;
    res.json(data);
  } catch (err) {
    console.error('Error reading mentee:', err);
    await logError('GET /api/mentee/:id', 'GET', err, req.params.id, 'critical');
    res.status(500).json({ error: 'Failed to read mentee data' });
  }
});

// ── PUT /api/mentee/:id ───────────────────────────────────────────────────────
// The only fields this route may save: the ones the app's screens send here.
// It applies to veterans and mentors alike. PINs, mentor notes, comments and
// mentor assignment each have their own route with its own checks, and AI output
// is saved by ai.js. A request with any other field is refused whole, so a
// missing entry shows up as a save error instead of silently lost work (THE-166).
// A new autosaved field must be added here.
const EDITABLE_FIELDS = new Set([
  'roles',
  'passions', 'strengths', 'aspirations',
  'tableStakes', 'tableStakesTags',
  'careerThread',
  'resumeBullets', 'resumeCompetencies', 'resumeCertifications', 'resumeEducation',
  'savedJobPostingText',
  'sessionPrepInput', 'sessionPrepNotes'
]);

router.put('/:id', requireMenteeOrMentor, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }
    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { id, createdAt, _id, __v, ...updates } = req.body;
    const refused = Object.keys(updates).filter((field) => !EDITABLE_FIELDS.has(field));
    if (refused.length > 0) {
      return res.status(400).json({ error: 'These fields cannot be changed here', fields: refused });
    }
    Object.assign(mentee, updates);
    mentee.updatedAt = new Date();

    // If roles were included, mark the Mixed sub-field as modified
    if (updates.roles !== undefined) mentee.markModified('roles');

    await mentee.save();
    res.json(mentee);
  } catch (err) {
    console.error('Error updating mentee:', err);
    await logError('PUT /api/mentee/:id', 'PUT', err, req.params.id);
    res.status(500).json({ error: 'Failed to update mentee data' });
  }
});

// ── POST /api/mentee/:id/roles ────────────────────────────────────────────────
router.post('/:id/roles', requireMenteeOrMentor, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }
    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    mentee.roles.push({
      id: randomUUID(),
      title: '',
      organization: '',
      startYear: '',
      endYear: '',
      whatIDid: '',
      howIDidIt: '',
      impact: '',
      aiFeedback: null,
      lastAnalyzed: null
    });
    mentee.updatedAt = new Date();
    await mentee.save();
    res.json(mentee);
  } catch (err) {
    console.error('Error adding role:', err);
    await logError('POST /api/mentee/:id/roles', 'POST', err, req.params.id);
    res.status(500).json({ error: 'Failed to add role' });
  }
});

// ── DELETE /api/mentee/:id/roles/:roleId ──────────────────────────────────────
router.delete('/:id/roles/:roleId', requireMenteeOrMentor, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }
    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    mentee.roles = mentee.roles.filter(r => r.id !== req.params.roleId);
    mentee.updatedAt = new Date();
    await mentee.save();
    res.json(mentee);
  } catch (err) {
    console.error('Error deleting role:', err);
    await logError('DELETE /api/mentee/:id/roles/:roleId', 'DELETE', err, req.params.id);
    res.status(500).json({ error: 'Failed to delete role' });
  }
});

// ── PATCH /api/mentee/:id/roles/:roleId ───────────────────────────────────────
// Atomic per-role field update. See THE-125: the old pattern (fetch the whole
// mentee, splice the patch into a JS copy of the roles array, PUT the whole
// array back) has a real race — if two roles have pending saves at once,
// whichever PUT lands last wins and silently drops the other role's edit,
// because each request's snapshot of the *other* role is stale by the time it
// writes. That's true whether the snapshot is stale by milliseconds (server
// re-fetch, THE-124's normal debounced path) or by however long a role sat
// edited-but-unsaved in another tab (the emergency-flush path this ticket
// actually reported).
//
// This route never reads-then-rewrites sibling roles at all. `arrayFilters` +
// dotted-path `$set` tells MongoDB to update only the fields on the one
// matched array element, atomically, at the database layer. Two concurrent
// PATCHes for two different roles can never collide — each only ever touches
// its own role's fields, never the array as a whole. A brand new empty role
// (POST /roles) or a role being deleted (DELETE above) are still whole-document
// operations, but those are rare, single-shot, user-initiated actions rather
// than the routine multi-field autosave/flush pattern this route replaces —
// left as-is rather than folded into this fix to keep scope to what THE-125
// actually described.
router.patch('/:id/roles/:roleId', requireMenteeOrMentor, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }
    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const roleExists = mentee.roles.some(r => r.id === req.params.roleId);
    if (!roleExists) {
      return res.status(404).json({ error: 'Role not found' });
    }

    // Never let a patch body overwrite the role's own id.
    const { id, ...patchFields } = req.body;
    if (Object.keys(patchFields).length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const setDoc = { updatedAt: new Date() };
    for (const [field, value] of Object.entries(patchFields)) {
      setDoc[`roles.$[role].${field}`] = value;
    }

    const updated = await Mentee.findOneAndUpdate(
      { id: req.params.id },
      { $set: setDoc },
      { arrayFilters: [{ 'role.id': req.params.roleId }], returnDocument: 'after' }
    );

    res.json(updated);
  } catch (err) {
    console.error('Error updating role:', err);
    await logError('PATCH /api/mentee/:id/roles/:roleId', 'PATCH', err, req.params.id);
    res.status(500).json({ error: 'Failed to update role' });
  }
});

// ── POST /api/mentee/:id/verify-pin ─────────────────────────────────────────
const PIN_MAX_TRIES = 5
const PIN_LOCK_MINUTES = [15, 60, 1440]

router.post('/:id/verify-pin', async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const { pin } = req.body;
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
      return res.status(400).json({ error: 'A 6-digit PIN is required' });
    }

    // Count this attempt in the database BEFORE comparing, in one atomic step,
    // and only when the account is not locked. Parallel guesses cannot all pass.
    const now = new Date();
    const counted = await Mentee.findOneAndUpdate(
      { id: req.params.id, $or: [{ pinLockedUntil: null }, { pinLockedUntil: { $lte: now } }] },
      { $inc: { pinFailedAttempts: 1 } },
      { returnDocument: 'after' }
    ).select('+pin +pinFailedAttempts +pinLockLevel');

    if (!counted) {
      const existing = await Mentee.findOne({ id: req.params.id }).select('+pinLockedUntil');
      if (!existing) return res.status(404).json({ error: 'Mentee not found' });
      const msLeft = existing.pinLockedUntil ? existing.pinLockedUntil.getTime() - now.getTime() : 0;
      return res.status(429).json({ error: 'locked', locked: true, verified: false, minutesLeft: Math.max(1, Math.ceil(msLeft / 60000)) });
    }

    const level = Math.min(counted.pinLockLevel || 0, PIN_LOCK_MINUTES.length - 1);
    const attempts = counted.pinFailedAttempts;

    // Over the limit (parallel guesses that slipped in before the lock was set): refuse without comparing.
    if (attempts > PIN_MAX_TRIES) {
      return res.status(429).json({ error: 'locked', locked: true, verified: false, minutesLeft: PIN_LOCK_MINUTES[level] });
    }

    const verified = typeof counted.pin === 'string' && counted.pin !== '' && counted.pin === pin;
    if (verified) {
      await Mentee.updateOne({ id: counted.id }, { $set: { pinFailedAttempts: 0, pinLockLevel: 0, pinLockedUntil: null } });
      req.session.verifiedMenteeId = counted.id;
      return res.json({ verified: true });
    }

    if (attempts >= PIN_MAX_TRIES) {
      const minutes = PIN_LOCK_MINUTES[level];
      await Mentee.updateOne(
        { id: counted.id },
        { $set: { pinLockedUntil: new Date(Date.now() + minutes * 60000), pinFailedAttempts: 0 }, $inc: { pinLockLevel: 1 } }
      );
      await logError('POST /api/mentee/:id/verify-pin', 'POST', new Error(`PIN locked for ${minutes} minutes after ${PIN_MAX_TRIES} wrong tries`), counted.id, 'notice');
      return res.status(429).json({ error: 'locked', locked: true, verified: false, minutesLeft: minutes });
    }

    res.json({ verified: false, triesLeft: PIN_MAX_TRIES - attempts, nextLockMinutes: PIN_LOCK_MINUTES[level] });
  } catch (err) {
    console.error('Error verifying PIN:', err);
    await logError('POST /api/mentee/:id/verify-pin', 'POST', err, req.params.id, 'critical');
    res.status(500).json({ error: 'Failed to verify PIN' });
  }
});

// ── POST /:id/target-roles — delete a target role ─────────────────────────────
router.delete('/:id/target-roles/:roleId', requireMenteeOrMentor, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) return res.status(404).json({ error: 'Mentee not found' });
    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    mentee.targetRoles = (mentee.targetRoles || []).filter(r => r.id !== req.params.roleId);
    mentee.updatedAt = new Date();
    mentee.markModified('targetRoles');
    await mentee.save();

    res.json(mentee);
  } catch (err) {
    console.error('Error deleting target role:', err);
    await logError('DELETE /api/mentee/:id/target-roles/:roleId', 'DELETE', err, req.params.id);
    res.status(500).json({ error: 'Failed to delete target role' });
  }
});


// ── PATCH /api/mentee/:id/mentor-notes ───────────────────────────────────────
router.patch('/:id/mentor-notes', requireMentor, async (req, res) => {
  try {
    await mongoose.connection.asPromise();
    const mentee = await Mentee.findOne({ id: req.params.id });
    if (!mentee) return res.status(404).json({ error: 'Mentee not found' });

    mentee.mentorNotes = req.body.mentorNotes ?? '';
    mentee.updatedAt = new Date();
    await mentee.save();

    res.json({ success: true });
  } catch (err) {
    console.error('Error saving mentor notes:', err);
    await logError('PATCH /api/mentee/:id/mentor-notes', 'PATCH', err, req.params.id);
    res.status(500).json({ error: 'Failed to save mentor notes' });
  }
});

module.exports = router;
