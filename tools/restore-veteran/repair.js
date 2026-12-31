// The repair itself (THE-198). Works on two connected "mentees" collections.
//
// It uses the MongoDB driver directly, not the app's Mentee model, so what was
// in the backup goes back exactly, with no defaults filled in along the way.
// Nothing here prints or returns a veteran's text, only lengths and names.

const crypto = require('crypto');
const { mongo } = require('mongoose');
const { SECTIONS, NEVER_RESTORED } = require('./sections');
const { StopError } = require('./guard');

const { EJSON } = mongo.BSON;
const exact = (value) => (value === undefined ? 'missing' : EJSON.stringify(value, { relaxed: false }));
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

function checkVeteranId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) {
    throw new StopError('Give one exact record name, such as maya-chen.');
  }
  return id;
}

function checkSections(names) {
  const unknown = names.filter((n) => !Object.hasOwn(SECTIONS, n));
  if (!names.length || unknown.length) {
    throw new StopError(
      `${unknown.length ? `Unknown section: ${unknown.join(', ')}. ` : 'No section was named. '}` +
      `Choose from: ${Object.keys(SECTIONS).join(', ')}.`
    );
  }
  return [...new Set(names)];
}

const fieldsOf = (sections) => sections.flatMap((s) => SECTIONS[s]);

async function findOne(collection, id, where) {
  const found = await collection.find({ id }).limit(2).toArray();
  if (found.length > 1) throw new StopError(`Refusing: ${where} holds more than one record named ${id}.`);
  return found[0] || null;
}

// A size a person can compare, never the text itself.
function describe(value) {
  if (value === undefined || value === null || value === '') return 'empty';
  if (Array.isArray(value)) {
    return value.length ? `${value.length} items, ${exact(value).length} characters` : 'empty';
  }
  if (typeof value === 'string') return `${value.length} characters`;
  if (value instanceof Date) return value.toISOString();
  return `${exact(value).length} characters`;
}

// A short code for "these two records, as they are now". A repair needs the code
// from the comparison, so it can't run without one or after either record changed.
// Wrong PIN tries don't count as a change, because a repair never touches them.
function comparisonCode(backup, live) {
  const watched = (doc) => {
    if (!doc) return 'no record';
    const kept = Object.keys(doc).filter((f) => f === 'updatedAt' || !NEVER_RESTORED.includes(f)).sort();
    return kept.map((f) => `${f}=${exact(doc[f])}`).join('\n');
  };
  return hash(`${backup.id}\n${watched(backup)}\n--\n${watched(live)}`).slice(0, 8);
}

async function readPair(backups, lives, id) {
  checkVeteranId(id);
  const backup = await findOne(backups, id, 'the backup');
  if (!backup) throw new StopError(`The backup has no record named ${id}.`);
  const live = await findOne(lives, id, 'the database being repaired');
  // A record deleted and made again under the same name could be another person.
  if (live && exact(live._id) !== exact(backup._id)) {
    throw new StopError(`Refusing: the two records named ${id} are not the same record.`);
  }
  return { backup, live };
}

async function compare(backups, lives, id) {
  const { backup, live } = await readPair(backups, lives, id);
  const code = comparisonCode(backup, live);
  if (!live) return { missing: true, code, backupSavedAt: backup.updatedAt };

  const sections = Object.entries(SECTIONS).map(([name, fields]) => {
    const differs = fields.filter((f) => exact(backup[f]) !== exact(live[f]));
    return {
      name,
      same: differs.length === 0,
      fields: differs.map((f) => ({ field: f, backup: describe(backup[f]), live: describe(live[f]) }))
    };
  });
  const known = new Set(['_id', '__v', ...NEVER_RESTORED, ...fieldsOf(Object.keys(SECTIONS))]);
  const notCovered = [...new Set([...Object.keys(backup), ...Object.keys(live)])]
    .filter((f) => !known.has(f) && exact(backup[f]) !== exact(live[f]));
  return { missing: false, code, sections, notCovered, backupSavedAt: backup.updatedAt, liveSavedAt: live.updatedAt };
}

// One fingerprint per record, worked out by the database, so no other veteran's
// text leaves it.
async function fingerprintOthers(lives, id) {
  const rows = await lives.aggregate([
    { $match: { id: { $ne: id } } },
    { $project: { id: 1, print: { $toHashedIndexKey: '$$ROOT' } } }
  ], { promoteLongs: false }).toArray();
  return new Map(rows.map((r) => [String(r._id), { id: r.id, print: String(r.print) }]));
}

function changedOthers(before, after) {
  const changed = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key);
    const b = after.get(key);
    if (!a || !b || a.print !== b.print) changed.push((a || b).id);
  }
  return changed;
}

// Puts `fields` of `source` into the live record, in one step, and only if the
// live record is still exactly the one that was read.
async function writeFields(lives, live, source, fields) {
  const filter = { _id: live._id, id: live.id };
  // $eq with null also matches a missing field, so ask for the exact case.
  for (const f of ['updatedAt', ...fields]) {
    filter[f] = live[f] === undefined ? { $exists: false } : { $eq: live[f], $exists: true };
  }
  const set = { updatedAt: new Date() };
  const unset = {};
  for (const f of fields) {
    if (source[f] === undefined) unset[f] = '';
    else set[f] = source[f];
  }
  const update = Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set };
  const result = await lives.updateOne(filter, update);
  if (result.matchedCount !== 1) {
    throw new StopError('Stopped: the record changed at the last moment. Nothing was written. Compare again.');
  }
}

// Reads the record back: the chosen fields match the source, all others are untouched.
async function confirm(lives, live, source, fields) {
  const now = await findOne(lives, live.id, 'the database being repaired');
  const wrong = [];
  for (const f of new Set([...Object.keys(live), ...Object.keys(now || {}), ...fields])) {
    if (f === 'updatedAt') continue;
    const expected = fields.includes(f) ? source[f] : live[f];
    if (!now || exact(now[f]) !== exact(expected)) wrong.push(f);
  }
  return wrong;
}

// saveCopy(copy) must store today's record before anything is written, and throw if it can't.
async function repair(backups, lives, { id, sections, code, wholeRecord = false, saveCopy }) {
  const { backup, live } = await readPair(backups, lives, id);
  if (code !== comparisonCode(backup, live)) {
    throw new StopError('Stopped: the code does not match. A record changed since the comparison, or the code was mistyped. Compare again.');
  }
  if (!live && !wholeRecord) {
    throw new StopError(`${id} does not exist in the database being repaired. Use --whole-record to put it all back.`);
  }
  if (live && wholeRecord) {
    throw new StopError('Refusing: --whole-record is only for a record that is gone. This one still exists, so name its sections.');
  }
  const chosen = wholeRecord ? [] : checkSections(sections || []);
  const fields = fieldsOf(chosen);
  const before = await fingerprintOthers(lives, id);

  await saveCopy({ id, sections: chosen, record: live, repairedTo: wholeRecord ? null : pick(backup, fields) });

  let wrong;
  if (wholeRecord) {
    await lives.insertOne(backup); // fails, writing nothing, if the record came back meanwhile
    wrong = await confirm(lives, backup, backup, []);
  } else {
    await writeFields(lives, live, backup, fields);
    wrong = await confirm(lives, live, backup, fields);
  }
  return { sections: chosen, wrong, others: changedOthers(before, await fingerprintOthers(lives, id)), checked: before.size };
}

const pick = (doc, fields) => Object.fromEntries(fields.filter((f) => doc[f] !== undefined).map((f) => [f, doc[f]]));

// Puts the sections of an earlier repair back to how they were before it.
async function undo(lives, copy, { saveCopy }) {
  checkVeteranId(copy.id);
  if (!copy.record) {
    throw new StopError('This repair put back a record that was gone. Undoing it would delete the record, so this tool will not do it.');
  }
  const chosen = checkSections(copy.sections);
  const fields = fieldsOf(chosen);
  const live = await findOne(lives, copy.id, 'the database being repaired');
  if (!live || exact(live._id) !== exact(copy.record._id)) {
    throw new StopError(`Refusing: the record named ${copy.id} is not the one that was repaired.`);
  }
  const moved = fields.filter((f) => exact(live[f]) !== exact(copy.repairedTo[f]));
  if (moved.length) {
    throw new StopError(`Stopped: these fields changed since the repair, and undoing would lose that work: ${moved.join(', ')}.`);
  }
  const before = await fingerprintOthers(lives, copy.id);
  await saveCopy({ id: copy.id, sections: chosen, record: live, repairedTo: pick(copy.record, fields) });
  await writeFields(lives, live, copy.record, fields);
  const wrong = await confirm(lives, live, copy.record, fields);
  return { sections: chosen, wrong, others: changedOthers(before, await fingerprintOthers(lives, copy.id)), checked: before.size };
}

module.exports = { compare, repair, undo, checkVeteranId, checkSections, exact };
