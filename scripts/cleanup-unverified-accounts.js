// Manual run of the unverified-account cleanup, for development and testing only.
//   npm run accounts:cleanup -- --dry-run   # report what would be deleted
//   npm run accounts:cleanup                # delete
// In production the scheduled job does this; there is deliberately no HTTP endpoint.
const env = require('../src/config/env');
const { sequelize } = require('../src/config/database');
const { cleanupUnverifiedAccounts, formatCleanupResult } = require('../src/modules/users/unverifiedAccountCleanup.service');

(async () => {
  if (env.NODE_ENV === 'production') {
    console.error('Refusing to run: manual cleanup is for development and testing only.');
    process.exitCode = 1;
    return;
  }
  try {
    const result = await cleanupUnverifiedAccounts({ dryRun: process.argv.includes('--dry-run') });
    console.log(`Database: ${sequelize.config.database}`);
    console.log(formatCleanupResult(result));
  } catch (err) {
    console.error(`Cleanup failed: ${err.name}: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
})();
