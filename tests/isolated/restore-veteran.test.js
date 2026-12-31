// Isolated tests for putting one veteran's record back (THE-198).
// They run the real tool and the real rehearsal against two throwaway MongoDBs,
// one standing in for the live database and one for the backup.
// Rules under test:
//   - only the named veteran and the named sections change
//   - the PIN, lockout, email and mentor stay as they are today
//   - production needs --production and the record name typed again, and can
//     never be the backup
//   - a repair needs the code from a comparison, and stops if a record changed
//   - today's record is saved first, privately, and undo puts it back
//   - no veteran's text and no database password is ever printed

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server-core');
const { mongo } = require('mongoose');
const { SERVER_DIR } = require('./helpers');
const { MENTEES } = require('../seed/fixtures');
const Mentee = require(path.join(SERVER_DIR, 'models', 'Mentee'));

const TOOL = path.join(__dirname, '..', '..', 'tools', 'restore-veteran');
const { SECTIONS, NEVER_RESTORED } = require(path.join(TOOL, 'sections'));
const { checkTarget, checkBackup, StopError } = require(path.join(TOOL, 'guard'));
const { repair, compare, exact } = require(path.join(TOOL, 'repair'));
const { run } = require(path.join(TOOL, 'restore-veteran'));
const cli = require(path.join(TOOL, 'cli'));
const rehearsal = require(path.join(TOOL, 'rehearse'));

const uri = (host) => `mongodb+srv://user:db-password-1@${host}/careercompass?appName=x`;
const PROD = uri('cluster0.2ekwwkb.mongodb.net');
const TEST_REGION = uri('staging.1jzbcwn.mongodb.net');
const TEMPORARY = uri('restoretest.abc1234.mongodb.net');

let servers;
let admin;
let dir;
let live;
let backup;
let mentorNote;

before(async () => {
  servers = await Promise.all([MongoMemoryServer.create(), MongoMemoryServer.create()]);
  admin = await Promise.all(servers.map((s) => mongo.MongoClient.connect(s.getUri())));
});
after(async () => {
  await Promise.all(admin.map((c) => c.close()));
  await Promise.all(servers.map((s) => s.stop()));
});

// Real-shaped records, saved through the app's own model rules.
const record = (m, extra = {}) => new Mentee({
  ...m.record, pin: '111111', mentorNotes: 'Old mentor note.', createdAt: new Date(1e12), updatedAt: new Date(1.7e12), ...extra
}).toObject({ depopulate: true });

beforeEach(async () => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'restore-')), 'copies');
  live = admin[0].db('test').collection('mentees');
  backup = admin[1].db('test').collection('mentees');
  await Promise.all([live.deleteMany({}), backup.deleteMany({}), admin[0].db('restore_rehearsal').dropDatabase()]);
  const records = MENTEES.map((m) => record(m));
  await backup.insertMany(records);
  await live.insertMany(records);
  mentorNote = 'Newer mentor note.';
  // Since the backup: Maya's work was damaged, and there is newer work to protect.
  await live.updateOne({ id: 'maya-chen' }, { $set: {
    strengths: '', 'roles.0.whatIDid': '', sessionPrepInput: 'Newer plan.', mentorNotes: mentorNote,
    pin: '222222', pinFailedAttempts: 3, email: 'new@example.com', mentorId: 'new-mentor', updatedAt: new Date(1.75e12)
  } });
  await live.updateOne({ id: 'test-mentee' }, { $set: { passions: 'Newer passions.' } });
});

// Runs the tool the way a person does: typed answers in order, output captured.
async function use(argv, answers, { program = run, during, liveAddress = () => '' } = {}) {
  const lines = [];
  const left = [...answers];
  const code = await program(argv, {
    ask: async (q) => {
      assert.ok(left.length, `The tool asked something unexpected: ${q}`);
      return left.shift();
    },
    connect: async (address) => {
      if (during) await during();
      const isBackup = address === TEMPORARY;
      return mongo.MongoClient.connect(servers[isBackup ? 1 : 0].getUri());
    },
    liveAddress,
    dir,
    log: (line) => lines.push(String(line))
  });
  return { code, out: lines.join('\n'), unused: left };
}

const maya = () => live.findOne({ id: 'maya-chen' });
const everything = async () => exact(await live.find({}).sort({ id: 1 }).toArray());
const P = '--production';
const codeIn = (out) => /(?:repair: |--code )([0-9a-f]{8})/.exec(out)[1];
const compareLive = () => use(['compare', P, '--veteran', 'maya-chen'], [PROD, TEMPORARY]);
const repairLive = (sections, code, typed = 'maya-chen') =>
  use(['repair', P, '--veteran', 'maya-chen', '--sections', sections, '--code', code], [PROD, TEMPORARY, typed]);

// ── The list of sections ─────────────────────────────────────────────────────

test('Sections: every field of the Mentee model is listed exactly once', () => {
  const model = [...new Set(Object.keys(Mentee.schema.paths).map((p) => p.split('.')[0]))]
    .filter((p) => p !== '_id' && p !== '__v').sort();
  const listed = [...Object.values(SECTIONS).flat(), ...NEVER_RESTORED].sort();
  assert.deepEqual(listed, model);
});

test('Sections: the PIN, lockout, email and mentor can never be restored', () => {
  for (const f of ['pin', 'pinFailedAttempts', 'pinLockLevel', 'pinLockedUntil', 'email', 'mentorId']) {
    assert.ok(NEVER_RESTORED.includes(f), f);
  }
});

// ── The two addresses ────────────────────────────────────────────────────────

test('Address: production needs --production, and --production needs production', () => {
  assert.throws(() => checkTarget(PROD, false), /--production was not used/);
  assert.throws(() => checkTarget(uri('CLUSTER0.2ekwwkb.mongodb.net.'), false), /--production was not used/);
  assert.throws(() => checkTarget(TEST_REGION, true), StopError);
  assert.throws(() => checkTarget(TEMPORARY, true), StopError);
  assert.throws(() => checkTarget(TEMPORARY, false), StopError);
  assert.equal(checkTarget(PROD, true).dbName, 'test');
  assert.equal(checkTarget(TEST_REGION, false).dbName, 'test');
});

test('Address: production is never the backup, and test data never reaches production', () => {
  for (const production of [true, false]) {
    assert.throws(() => checkBackup(PROD, production), StopError);
    assert.throws(() => checkBackup(uri('other.2ekwwkb.mongodb.net'), production), StopError);
  }
  assert.throws(() => checkBackup(TEST_REGION, true), StopError);
  assert.throws(() => checkBackup(TEMPORARY, false), StopError);
  assert.equal(checkBackup(TEMPORARY, true).dbName, 'test');
  assert.equal(checkBackup(TEST_REGION, false).dbName, 'restore_rehearsal');
});

test('Address: a missing, many-host or unreadable address is refused', () => {
  for (const bad of ['', 'mongodb://user:pass@a:1,b:2/x', 'mongodb+srv://', 'postgres://x']) {
    assert.throws(() => checkTarget(bad, true), StopError);
  }
});

test('Address: a refused address is never connected to', async () => {
  const lines = [];
  const code = await run(['compare', '--veteran', 'maya-chen'], {
    ask: async () => PROD, connect: () => assert.fail('connected'), dir, log: (l) => lines.push(l)
  });
  assert.equal(code, 1);
  assert.match(lines.join('\n'), /STOPPED\. Refusing/);
});

test('Address: with --production the live address comes from .env, and only the backup is asked for', async () => {
  const { code, out } = await use(['compare', P, '--veteran', 'maya-chen'], [TEMPORARY], { liveAddress: () => PROD });
  assert.equal(code, 0, out);
  assert.match(out, /read from your \.env file/);
  assert.ok(!out.includes('db-password-1'));
});

test('Address: the .env address still has to pass the production check', async () => {
  const { code, out } = await use(['compare', P, '--veteran', 'maya-chen'], [], { liveAddress: () => TEST_REGION });
  assert.equal(code, 1);
  assert.match(out, /--production was used, but the repair address points at staging/);
});

test('Address: without --production, .env is never read', async () => {
  const { code, out } = await use(['compare', '--veteran', 'maya-chen'], [TEST_REGION, TEST_REGION],
    { liveAddress: () => assert.fail('.env was read') });
  assert.match(out, /no record named maya-chen/);
  assert.equal(code, 1);
});

test('Address: .env is read with or without quotes, and a missing file or setting gives nothing', () => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'env');
  for (const line of [`MONGODB_URI=${PROD}`, `MONGODB_URI="${PROD}"\r`, `OTHER=x\nMONGODB_URI='${PROD}' `]) {
    fs.writeFileSync(file, `${line}\n`);
    assert.equal(cli.liveAddress(file), PROD);
  }
  fs.writeFileSync(file, 'OTHER=x\n');
  assert.equal(cli.liveAddress(file), '');
  assert.equal(cli.liveAddress(path.join(dir, 'missing')), '');
});

test('Connection: one that never answers is given up on, and closed', async () => {
  let closed = false;
  class Stuck {
    connect() { return new Promise(() => {}); }
    async close() { closed = true; }
  }
  await assert.rejects(cli.connect(PROD, { limitMs: 50, Client: Stuck }), /No connection after 0\.05 seconds/);
  assert.ok(closed);
});

// ── Comparing ────────────────────────────────────────────────────────────────

test('Compare: names what differs by length, changes nothing, prints no text', async () => {
  const before = await everything();
  const { code, out } = await compareLive();
  assert.equal(code, 0);
  assert.match(out, /DIFFERENT {2}jobs/);
  assert.match(out, /DIFFERENT {2}passions-strengths-aspirations/);
  assert.match(out, /strengths: backup \d+ characters; today empty/);
  assert.match(out, /same {7}resume/);
  assert.equal(await everything(), before);
  assert.equal(fs.existsSync(dir), false);
  const was = MENTEES.find((m) => m.record.id === 'maya-chen').record;
  for (const secret of [was.strengths, was.roles[0].whatIDid, 'Newer plan.', mentorNote, '111111', '222222', 'db-password-1']) {
    assert.ok(!out.includes(secret), `printed: ${secret}`);
  }
});

// ── Repairing ────────────────────────────────────────────────────────────────

test('Repair: puts back the named sections only, and nobody else changes', async () => {
  const before = await maya();
  const alex = exact(await live.findOne({ id: 'test-mentee' }));
  const date = exact(await live.findOne({ id: 'date-test' }));
  const { out } = await compareLive();
  const done = await repairLive('jobs,passions-strengths-aspirations', codeIn(out));
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /the other 2 records are unchanged/);
  assert.ok(!done.out.includes('db-password-1'));

  const now = await maya();
  const was = await backup.findOne({ id: 'maya-chen' });
  assert.equal(exact(now.roles), exact(was.roles));
  assert.equal(now.strengths, was.strengths);
  assert.equal(now.sessionPrepInput, 'Newer plan.');
  assert.equal(now.mentorNotes, mentorNote);
  for (const f of ['pin', 'pinFailedAttempts', 'email', 'mentorId']) assert.equal(now[f], before[f], f);
  assert.ok(now.updatedAt > before.updatedAt);
  assert.equal(exact(await live.findOne({ id: 'test-mentee' })), alex);
  assert.equal(exact(await live.findOne({ id: 'date-test' })), date);
});

test('Repair: a field the backup does not have is removed, not left damaged', async () => {
  await backup.updateOne({ id: 'maya-chen' }, { $unset: { savedJobPostingText: '' } });
  await live.updateOne({ id: 'maya-chen' }, { $set: { savedJobPostingText: 'damage' } });
  const { out } = await compareLive();
  assert.equal((await repairLive('job-comparisons', codeIn(out))).code, 0);
  assert.equal('savedJobPostingText' in (await maya()), false);
});

test('Repair: a wrong code, or a change since the comparison, stops it', async () => {
  const { out } = await compareLive();
  await live.updateOne({ id: 'maya-chen' }, { $set: { tableStakes: 'Just typed.', updatedAt: new Date() } });
  const before = await everything();
  for (const code of [codeIn(out), '00000000']) {
    const done = await repairLive('jobs', code);
    assert.equal(done.code, 1);
    assert.match(done.out, /code does not match/);
  }
  assert.equal(await everything(), before);
  assert.equal(fs.existsSync(dir), false);
});

test('Repair: a save at the very last moment stops it, and that save survives', async () => {
  const { code } = await compare(backup, live, 'maya-chen');
  await assert.rejects(repair(backup, live, {
    id: 'maya-chen', sections: ['jobs'], code,
    saveCopy: () => live.updateOne({ id: 'maya-chen' }, { $set: { 'roles.1.impact': 'Just typed.' } })
  }), /changed at the last moment/);
  const now = await maya();
  assert.equal(now.roles[1].impact, 'Just typed.');
  assert.equal(now.roles[0].whatIDid, '');
});

test('Repair: if the copy of today\'s record cannot be saved, nothing is written', async () => {
  const before = await everything();
  const { code } = await compare(backup, live, 'maya-chen');
  await assert.rejects(repair(backup, live, {
    id: 'maya-chen', sections: ['jobs'], code, saveCopy: async () => { throw new Error('disk full'); }
  }), /disk full/);
  assert.equal(await everything(), before);
});

test('Repair: a change to another veteran during the run is reported', async () => {
  const { code } = await compare(backup, live, 'maya-chen');
  const result = await repair(backup, live, {
    id: 'maya-chen', sections: ['jobs'], code,
    saveCopy: () => live.updateOne({ id: 'date-test' }, { $set: { passions: 'Working right now.' } })
  });
  assert.deepEqual(result.others, ['date-test']);
  assert.deepEqual(result.wrong, []);
});

test('Repair: on production, the record name must be typed again', async () => {
  const before = await everything();
  const { out } = await compareLive();
  const done = await repairLive('jobs', codeIn(out), 'maya');
  assert.equal(done.code, 1);
  assert.match(done.out, /names do not match/);
  assert.equal(await everything(), before);
});

test('Repair: blank, partial, listed or unknown names are refused', async () => {
  for (const name of ['', 'maya chen', 'maya-chen,date-test', '*', '.*', 'Maya-Chen']) {
    const done = await use(['compare', P, '--veteran', name], []);
    assert.equal(done.code, 1, name);
    assert.match(done.out, /one exact record name/);
  }
  const partial = await use(['compare', P, '--veteran', 'maya'], [PROD, TEMPORARY]);
  assert.match(partial.out, /no record named maya\./);
});

test('Repair: unknown sections, "all", and no code are refused before connecting', async () => {
  for (const extra of [['--sections', 'all', '--code', 'x'], ['--sections', 'pin', '--code', 'x'], ['--sections', 'jobs'], ['--code', 'x'],
    ['--sections', 'jobs', '--whole-record', '--code', 'x'], ['--sections', 'constructor', '--code', 'x']]) {
    const done = await use(['repair', P, '--veteran', 'maya-chen', ...extra], []);
    assert.equal(done.code, 1, extra.join(' '));
    assert.match(done.out, /^STOPPED\. /);
  }
});

test('Repair: a different record under the same name is refused', async () => {
  const { _id, ...rest } = await maya();
  await live.deleteOne({ _id });
  await live.insertOne(rest);
  assert.match((await compareLive()).out, /not the same record/);
});

// ── A record that is gone ────────────────────────────────────────────────────

test('Whole record: only for a record that is gone, and it all comes back', async () => {
  const { out } = await compareLive();
  const whole = (code) => use(['repair', P, '--veteran', 'maya-chen', '--whole-record', '--code', code], [PROD, TEMPORARY, 'maya-chen']);
  assert.match((await whole(codeIn(out))).out, /only for a record that is gone/);

  await live.deleteOne({ id: 'maya-chen' });
  const gone = await compareLive();
  assert.match(gone.out, /does not exist/);
  assert.match((await repairLive('jobs', codeIn(gone.out))).out, /Use --whole-record/);
  assert.equal(await maya(), null);
  const done = await whole(codeIn(gone.out));
  assert.equal(done.code, 0, done.out);
  assert.equal(exact(await maya()), exact(await backup.findOne({ id: 'maya-chen' })));

  const file = path.join(dir, fs.readdirSync(dir)[0]);
  assert.match((await use(['undo', P, '--copy', file], [PROD, 'maya-chen'])).out, /would delete the record/);
});

// ── The saved copy and undo ──────────────────────────────────────────────────

test('Undo: puts the repaired sections back, keeps newer work, and the copy is private', async () => {
  const before = await maya();
  const { out } = await compareLive();
  await repairLive('jobs', codeIn(out));
  const [name] = fs.readdirSync(dir);
  const file = path.join(dir, name);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('db-password-1'));

  await live.updateOne({ id: 'maya-chen' }, { $set: { tableStakes: 'After the repair.' } });
  const done = await use(['undo', P, '--copy', file], [PROD, 'maya-chen']);
  assert.equal(done.code, 0, done.out);
  const now = await maya();
  assert.equal(exact(now.roles), exact(before.roles));
  assert.equal(now.tableStakes, 'After the repair.');
});

test('Undo: refuses to lose work typed since the repair, or to use another region\'s copy', async () => {
  const { out } = await compareLive();
  await repairLive('jobs', codeIn(out));
  const file = path.join(dir, fs.readdirSync(dir)[0]);
  assert.match((await use(['undo', '--copy', file], [TEST_REGION])).out, /that copy came from cluster0/);
  await live.updateOne({ id: 'maya-chen' }, { $set: { 'roles.0.impact': 'Typed since.' } });
  const before = await everything();
  assert.match((await use(['undo', P, '--copy', file], [PROD, 'maya-chen'])).out, /would lose that work: roles/);
  assert.equal(await everything(), before);
});

test('Errors: the database password is hidden if the driver quotes the address', async () => {
  const lines = [];
  await run(['compare', P, '--veteran', 'maya-chen'], {
    ask: async () => PROD, liveAddress: () => '', dir, log: (l) => lines.push(l),
    connect: async (u) => { throw new Error(`cannot reach ${u} or mongodb://user:db-password-1@shard:27017`); }
  });
  assert.match(lines.join('\n'), /address hidden/);
  assert.ok(!lines.join('\n').includes('db-password-1'));
});

// ── The rehearsal, start to finish ───────────────────────────────────────────

test('Rehearsal: every step passes in order, and clean-up leaves no trace', async () => {
  await live.deleteMany({});
  await live.insertMany(await backup.find({}).toArray());
  const start = await everything();
  const step = async (name) => {
    const r = await use([name], [TEST_REGION], { program: rehearsal.run });
    return r;
  };
  const ok = async (name) => { const r = await step(name); assert.equal(r.code, 0, r.out); };

  await ok('copy');
  assert.equal((await step('copy')).code, 1);
  await ok('damage');
  assert.equal((await step('check-repaired')).code, 1); // the check can fail
  const { out } = await use(['compare', '--veteran', 'maya-chen'], [TEST_REGION, TEST_REGION]);
  const fixed = await use(['repair', '--veteran', 'maya-chen', '--sections', 'jobs,passions-strengths-aspirations', '--code', codeIn(out)], [TEST_REGION, TEST_REGION]);
  assert.equal(fixed.code, 0, fixed.out);
  await ok('check-repaired');
  assert.equal((await step('check-undone')).code, 1);
  const file = path.join(dir, fs.readdirSync(dir)[0]);
  assert.equal((await use(['undo', '--copy', file], [TEST_REGION])).code, 0);
  await ok('check-undone');
  await ok('clean-up');
  assert.equal(await everything(), start);
  assert.equal(await admin[0].db('restore_rehearsal').collection('mentees').countDocuments(), 0);
});

test('Rehearsal: refuses production, and a database holding anyone else', async () => {
  assert.match((await use(['damage'], [PROD], { program: rehearsal.run })).out, /Refusing/);
  await live.insertOne({ id: 'someone-real', name: 'x' });
  const before = await everything();
  for (const step of ['copy', 'damage', 'clean-up']) {
    assert.match((await use([step], [TEST_REGION], { program: rehearsal.run })).out, /not the made-up veterans/);
  }
  assert.equal(await everything(), before);
});
