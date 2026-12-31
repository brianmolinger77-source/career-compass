// Checks on the two database addresses, before anything connects (THE-198).
// Pure functions: no network, so the automatic tests can cover them fully.

class StopError extends Error {}

const PRODUCTION_HOST = 'cluster0.2ekwwkb.mongodb.net';
const PRODUCTION_PROJECT = '.2ekwwkb.mongodb.net'; // any cluster in production's project
const TEST_REGION_HOST = 'staging.1jzbcwn.mongodb.net';
const LIVE_DB = 'test'; // the database name the app uses, in both regions
const STAND_IN_DB = 'restore_rehearsal'; // the pretend backup in the test region

function readHost(uri, label) {
  if (!uri) throw new StopError(`No ${label} address was given.`);
  // Only the single-host mongodb+srv:// form, so there is exactly one host to check.
  if (!uri.startsWith('mongodb+srv://')) {
    throw new StopError(`The ${label} address must start with mongodb+srv://`);
  }
  let host;
  try {
    host = new URL(uri).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    host = '';
  }
  if (!host) throw new StopError(`The ${label} address could not be read.`);
  return host;
}

const isProduction = (host) => host === PRODUCTION_HOST || host.endsWith(PRODUCTION_PROJECT);

// The database being repaired: the test region, or production with the extra switch.
function checkTarget(uri, production) {
  const host = readHost(uri, 'repair');
  if (production) {
    if (host !== PRODUCTION_HOST) {
      throw new StopError(`Refusing: --production was used, but the repair address points at ${host}.`);
    }
  } else if (isProduction(host)) {
    throw new StopError('Refusing: the repair address is production, and --production was not used.');
  } else if (host !== TEST_REGION_HOST) {
    throw new StopError(`Refusing: ${host} is neither the test region nor production.`);
  }
  return { host, dbName: LIVE_DB };
}

// The backup being read. Never production. The test region can only be its own
// pretend backup, so made-up data can't be copied into production.
function checkBackup(uri, production) {
  const host = readHost(uri, 'backup');
  if (isProduction(host)) {
    throw new StopError('Refusing: the backup address is production. The two addresses may be swapped.');
  }
  if (production) {
    if (host === TEST_REGION_HOST) {
      throw new StopError('Refusing: the test region cannot be the backup for production.');
    }
    return { host, dbName: LIVE_DB };
  }
  if (host !== TEST_REGION_HOST) {
    throw new StopError('Refusing: a real backup may only be used with --production.');
  }
  return { host, dbName: STAND_IN_DB };
}

module.exports = {
  checkTarget, checkBackup, StopError,
  PRODUCTION_HOST, TEST_REGION_HOST, LIVE_DB, STAND_IN_DB
};
