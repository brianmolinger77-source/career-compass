// Safety checks for the staging seed script (THE-178 Stage 2).
//
// Three locks. Any one of them stops the script before it writes anything.
//   1. Production's host is refused by name, whatever else is set.
//   2. The connection host must exactly match STAGING_DB_HOST.
//   3. The database must hold nothing but the seed accounts. Production holds
//      real veterans, so this lock alone would stop a run against it.

const PRODUCTION_HOSTS = ['cluster0.2ekwwkb.mongodb.net'];

class GuardError extends Error {}

// Locks 1 and 2. Pure: no network, so the automatic tests can cover it fully.
function checkConnectionString(uri, stagingHost) {
  if (!uri) throw new GuardError('MONGODB_URI_STAGING is not set.');
  if (!stagingHost) throw new GuardError('STAGING_DB_HOST is not set.');

  // Only the single-host mongodb+srv:// form, so there is exactly one host to check.
  if (!uri.startsWith('mongodb+srv://')) {
    throw new GuardError('The staging address must start with mongodb+srv://');
  }

  let host;
  try {
    host = new URL(uri).hostname.toLowerCase();
  } catch {
    throw new GuardError('The staging address could not be read.');
  }

  const expected = stagingHost.trim().toLowerCase();
  if (PRODUCTION_HOSTS.includes(host) || PRODUCTION_HOSTS.includes(expected)) {
    throw new GuardError(`Refusing: ${host} is the production database.`);
  }
  if (host !== expected) {
    throw new GuardError(`Refusing: the address points at ${host}, but STAGING_DB_HOST says ${expected}.`);
  }
  return host;
}

// Lock 3. Reads only. Lists anything in the database that the seed did not make.
async function checkOnlySeedRecords(Mentee, Mentor, menteeIds, mentorIds) {
  const strangers = await Mentee.find({ id: { $nin: menteeIds } }).select('id -_id').limit(5).lean();
  const strangerMentors = await Mentor.find({ id: { $nin: mentorIds } }).select('id -_id').limit(5).lean();
  if (strangers.length || strangerMentors.length) {
    const found = [...strangers, ...strangerMentors].map((d) => d.id).join(', ');
    throw new GuardError(
      `Refusing: this database holds records the seed did not create (${found}). ` +
      'Staging should hold only the seed accounts, so this may not be staging.'
    );
  }
}

module.exports = { checkConnectionString, checkOnlySeedRecords, GuardError, PRODUCTION_HOSTS };
