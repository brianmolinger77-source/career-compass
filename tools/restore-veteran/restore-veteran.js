#!/usr/bin/env node
// Puts one veteran's damaged work back from a backup, and leaves every other
// record alone (THE-198). Steps for a real repair are in README.md beside this file.
//
//   npm run restore:veteran -- compare --veteran maya-chen
//   npm run restore:veteran -- repair  --veteran maya-chen --sections jobs,story --code 1a2b3c4d
//   npm run restore:veteran -- undo    --copy /path/to/the/saved/copy.json
//
// Add --production to work on the live site. Without it, only the test region
// is allowed. With it, the live address comes from this Mac's .env file, so the
// only address to paste is the backup's. No address is ever shown or saved.

const { parseArgs } = require('util');
const { checkTarget, checkBackup, StopError } = require('./guard');
const { compare, repair, undo, checkVeteranId, checkSections } = require('./repair');
const cli = require('./cli');

const when = (d) => (d instanceof Date ? d.toLocaleString() : 'unknown');

function readArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        veteran: { type: 'string' },
        sections: { type: 'string' },
        code: { type: 'string' },
        copy: { type: 'string' },
        'whole-record': { type: 'boolean', default: false },
        production: { type: 'boolean', default: false }
      }
    });
  } catch (err) {
    throw new StopError(err.message);
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (positionals.length !== 1 || !['compare', 'repair', 'undo'].includes(command)) {
    throw new StopError('Start with one of: compare, repair, undo.');
  }
  if (command === 'undo') {
    if (!values.copy) throw new StopError('Name the saved copy with --copy.');
  } else {
    checkVeteranId(values.veteran);
  }
  if (command === 'repair') {
    if (!values.code) throw new StopError('Run compare first, then give its code with --code.');
    if (values['whole-record'] === Boolean(values.sections)) {
      throw new StopError('Name the sections with --sections, or use --whole-record for a record that is gone.');
    }
  }
  const sections = values.sections ? checkSections(values.sections.split(',').map((s) => s.trim())) : [];
  return { ...values, command, sections };
}

function printComparison(result, id, log) {
  log(`\nBackup copy last saved: ${when(result.backupSavedAt)}`);
  if (result.missing) {
    log(`${id} does not exist in the database being repaired. The backup has it.`);
    log(`To put the whole record back, use --whole-record --code ${result.code}`);
    return;
  }
  log(`Today's copy last saved: ${when(result.liveSavedAt)}\n`);
  for (const s of result.sections) {
    log(`${s.same ? 'same     ' : 'DIFFERENT'}  ${s.name}`);
    for (const f of s.fields) log(`             ${f.field}: backup ${f.backup}; today ${f.live}`);
  }
  if (result.notCovered.length) log(`\nAlso different, and not something this tool repairs: ${result.notCovered.join(', ')}`);
  log(`\nNothing was changed. Code for a repair: ${result.code}`);
}

function printResult(result, log) {
  if (result.wrong.length) {
    log(`\nCHECK THIS: these fields are not as expected after the change: ${result.wrong.join(', ')}. The veteran may have the page open.`);
  } else {
    log('\nConfirmed: read the record back, and it is as expected.');
  }
  if (result.others.length) {
    log(`CHECK THIS: other records changed during the run: ${result.others.join(', ')}. They may have been working at that moment. This tool writes to one record only.`);
  } else {
    log(`Confirmed: the other ${result.checked} records are unchanged.`);
  }
  return result.wrong.length || result.others.length ? 2 : 0;
}

// Returns the exit code: 0 done, 1 stopped, 2 done but something needs a look.
// ask, connect, liveAddress, dir and log can be replaced by the automatic tests.
async function run(argv, { ask = cli.ask, connect = cli.connect, liveAddress = cli.liveAddress, dir = cli.COPY_DIR, log = console.log } = {}) {
  const clients = [];
  const secrets = [];
  const open = async (question, check, known = '') => {
    if (known) log("Live site's address: read from your .env file.");
    const uri = known || await ask(question, { hidden: true });
    secrets.push(uri);
    const place = check(uri);
    log(`Connecting to ${place.host} ...`);
    const client = await connect(uri);
    clients.push(client);
    return { ...place, mentees: client.db(place.dbName).collection('mentees') };
  };

  try {
    const args = readArgs(argv);
    const live = await open('Address of the database to repair (hidden as you paste): ', (u) => checkTarget(u, args.production),
      args.production ? liveAddress() : '');

    if (args.command === 'undo') {
      const copy = cli.readCopy(args.copy, live.host);
      if (args.production) await typeNameAgain(ask, copy.id);
      return printResult(await undo(live.mentees, copy, { saveCopy: cli.saveCopyTo(dir, live.host, log) }), log);
    }

    const backup = await open('Address of the BACKUP, the temporary cluster (hidden as you paste): ', (u) => checkBackup(u, args.production));
    if (args.command === 'compare') {
      printComparison(await compare(backup.mentees, live.mentees, args.veteran), args.veteran, log);
      return 0;
    }

    if (args.production || args['whole-record']) await typeNameAgain(ask, args.veteran);
    return printResult(await repair(backup.mentees, live.mentees, {
      id: args.veteran,
      sections: args.sections,
      code: args.code,
      wholeRecord: args['whole-record'],
      saveCopy: cli.saveCopyTo(dir, live.host, log)
    }), log);
  } catch (err) {
    log(err instanceof StopError
      ? `STOPPED. ${err.message}`
      : `STOPPED by an unexpected error. Run compare to see where things stand. ${cli.safeMessage(err, secrets)}`);
    return 1;
  } finally {
    await Promise.all(clients.map((c) => c.close()));
  }
}

async function typeNameAgain(ask, id) {
  if ((await ask(`This changes ${id}. Type the record name again to go ahead: `)) !== id) {
    throw new StopError('The names do not match. Nothing was changed.');
  }
}

if (require.main === module) run(process.argv.slice(2)).then((code) => process.exit(code)); // a stuck connection can't keep it open

module.exports = { run };
