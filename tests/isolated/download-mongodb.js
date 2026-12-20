// Runs once before the isolated tests (npm's pretest:isolated hook).
//
// node --test runs each test file in its own process, at the same time. On a
// fresh machine, such as every GitHub Actions run, each process used to start
// downloading the MongoDB binary at once, and they could trip over the
// download's lock file ("Cannot unlock file ... 7.0.24.lock", PR 4's third CI
// run). Downloading it here first means every test process finds it ready.
// Where it is already cached, or MONGOMS_SYSTEM_BINARY points at one, this
// returns at once.

const { MongoBinary } = require('mongodb-memory-server-core');

MongoBinary.getPath()
  .then((binaryPath) => console.log('MongoDB binary ready:', binaryPath))
  .catch((err) => {
    console.error('Could not get the MongoDB binary:', err);
    process.exit(1);
  });
