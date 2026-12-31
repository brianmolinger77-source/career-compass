#!/usr/bin/env node
// Sets up and checks a rehearsal of the restore tool, in the test region only,
// on the made-up veterans (THE-198). There is no --production here on purpose.
//
//   npm run restore:rehearse -- copy             copy the made-up veterans to a pretend backup
//   npm run restore:rehearse -- damage           damage Maya, and add newer work to Maya and Alex
//   npm run restore:rehearse -- check-repaired   after the repair
//   npm run restore:rehearse -- check-undone     after the undo
//   npm run restore:rehearse -- clean-up         put both back as they were, and delete the pretend backup

const { checkTarget, StopError, LIVE_DB, STAND_IN_DB } = require('./guard');
const { exact } = require('./repair');
const cli = require('./cli');

const MADE_UP = ['maya-chen', 'test-mentee', 'date-test'];
const NEWER_WORK = 'Rehearsal: this newer work must survive the repair.';
const STEPS = ['copy', 'damage', 'check-repaired', 'check-undone', 'clean-up'];

const damagedRoles = (roles) => roles.map((r, i) => (i === 0 ? { ...r, whatIDid: '', howIDidIt: '', impact: '' } : r));

async function rehearse(step, db, pretend, log) {
  const live = db.collection('mentees');
  const strangers = await live.countDocuments({ id: { $nin: MADE_UP } });
  if (strangers) throw new StopError(`Refusing: this database holds ${strangers} records that are not the made-up veterans.`);

  if (step === 'copy') {
    if (await pretend.countDocuments({})) throw new StopError('A pretend backup is already there. Run clean-up first.');
    const records = await live.find({}).toArray();
    if (records.length !== MADE_UP.length) throw new StopError(`Expected ${MADE_UP.length} made-up veterans and found ${records.length}.`);
    await pretend.insertMany(records);
    log(`Copied ${records.length} made-up veterans to the pretend backup.`);
    return;
  }

  const read = async (col, id) => {
    const doc = await col.findOne({ id });
    if (!doc) throw new StopError(`${id} was not found. Run copy first.`);
    return doc;
  };
  const maya = { was: await read(pretend, 'maya-chen'), now: await read(live, 'maya-chen') };
  const alex = { was: await read(pretend, 'test-mentee'), now: await read(live, 'test-mentee') };

  if (step === 'damage') {
    if (!maya.was.strengths || !maya.was.roles?.length) throw new StopError('Maya has no strengths or jobs to damage.');
    await live.updateOne({ _id: maya.now._id }, { $set: {
      strengths: '', roles: damagedRoles(maya.was.roles), sessionPrepInput: NEWER_WORK, updatedAt: new Date()
    } });
    await live.updateOne({ _id: alex.now._id }, { $set: { sessionPrepInput: NEWER_WORK, updatedAt: new Date() } });
    log("Blanked Maya's strengths and first job. Added newer work to Maya and Alex.");
    return;
  }

  if (step === 'clean-up') {
    for (const { was } of [maya, alex]) await live.replaceOne({ _id: was._id }, was);
    await pretend.drop();
    log('Maya and Alex are back as they were, and the pretend backup is gone.');
    return;
  }

  const repaired = step === 'check-repaired';
  const checks = [
    [repaired ? "Maya's strengths are back" : "Maya's strengths are blank again",
      maya.now.strengths === (repaired ? maya.was.strengths : '')],
    [repaired ? "Maya's jobs are back" : "Maya's first job is blank again",
      exact(maya.now.roles) === exact(repaired ? maya.was.roles : damagedRoles(maya.was.roles))],
    ["Maya's newer work is still there", maya.now.sessionPrepInput === NEWER_WORK],
    ["Alex's newer work is still there", alex.now.sessionPrepInput === NEWER_WORK],
    ["Maya's PIN is unchanged", exact(maya.now.pin) === exact(maya.was.pin)]
  ];
  for (const [name, ok] of checks) log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (checks.some(([, ok]) => !ok)) throw new StopError('At least one check failed.');
}

async function run(argv, { ask = cli.ask, connect = cli.connect, log = console.log } = {}) {
  let client;
  let uri;
  try {
    if (argv.length !== 1 || !STEPS.includes(argv[0])) throw new StopError(`Use one step: ${STEPS.join(', ')}.`);
    uri = await ask('Test region address (hidden as you paste): ', { hidden: true });
    const { host } = checkTarget(uri, false);
    log(`Connecting to ${host} ...`);
    client = await connect(uri);
    await rehearse(argv[0], client.db(LIVE_DB), client.db(STAND_IN_DB).collection('mentees'), log);
    return 0;
  } catch (err) {
    log(err instanceof StopError ? `STOPPED. ${err.message}` : `STOPPED by an unexpected error. ${cli.safeMessage(err, [uri])}`);
    return 1;
  } finally {
    if (client) await client.close();
  }
}

if (require.main === module) run(process.argv.slice(2)).then((code) => { process.exitCode = code; });

module.exports = { run };
