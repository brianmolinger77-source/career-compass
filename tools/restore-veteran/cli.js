// Shared by the restore tool and its rehearsal: questions, connections and the
// saved copy (THE-198).

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const dotenv = require('dotenv');
const { mongo } = require('mongoose');
const { StopError } = require('./guard');

const { EJSON } = mongo.BSON;
const COPY_DIR = path.join(os.homedir(), 'career-compass-repairs');
const ENV_FILE = path.join(__dirname, '..', '..', '.env');
const CONNECT_LIMIT_MS = 40000;

// The live site's address from this Mac's .env file, or '' if it isn't there.
// Only used with --production, and the address check still has to accept it.
function liveAddress(file = ENV_FILE) {
  try {
    return (dotenv.parse(fs.readFileSync(file)).MONGODB_URI || '').trim();
  } catch {
    return '';
  }
}

// Asks a question in the Terminal. With hidden: true, nothing typed or pasted is
// shown, because the database addresses hold passwords.
function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
    if (hidden) rl._writeToOutput = () => {};
  });
}

// The driver's own limit doesn't cover every step (looking up the address, for
// one), and a live run once sat for minutes. This limit covers all of it.
async function connect(uri, { limitMs = CONNECT_LIMIT_MS, Client = mongo.MongoClient } = {}) {
  const client = new Client(uri, { serverSelectionTimeoutMS: 15000 });
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new StopError(`No connection after ${limitMs / 1000} seconds. Nothing was changed. Try again.`)), limitMs);
  });
  try {
    await Promise.race([client.connect(), limit]);
    return client;
  } catch (err) {
    client.close().catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Only this Mac account can open the folder or the file. An existing file is never replaced.
function saveCopyTo(dir, host, log) {
  return async (copy) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `${copy.id}-${stamp}.json`);
    fs.writeFileSync(file, EJSON.stringify({ tool: 'restore-veteran', host, ...copy }, { relaxed: false }), { mode: 0o600, flag: 'wx' });
    const check = EJSON.parse(fs.readFileSync(file, 'utf8'), { relaxed: false });
    if (check.id !== copy.id) throw new StopError('The copy of today\'s record could not be read back. Nothing was changed.');
    log(`Saved a copy of today's record: ${file}`);
  };
}

function readCopy(file, host) {
  let copy;
  try {
    copy = EJSON.parse(fs.readFileSync(file, 'utf8'), { relaxed: false });
  } catch {
    throw new StopError('The saved copy could not be read. Check the file name.');
  }
  if (!copy || copy.tool !== 'restore-veteran') throw new StopError('That file was not made by this tool.');
  if (copy.host !== host) {
    throw new StopError(`Refusing: that copy came from ${copy.host}, but the repair address points at ${host}.`);
  }
  return copy;
}

// Error text from the driver can quote the address, password included.
function safeMessage(err, secrets) {
  let text = String(err && err.message);
  for (const s of secrets) if (s) text = text.split(s).join('[address hidden]');
  return text.replace(/\/\/[^@\s/]+@/g, '//[hidden]@');
}

module.exports = { ask, connect, liveAddress, saveCopyTo, readCopy, safeMessage, COPY_DIR };
