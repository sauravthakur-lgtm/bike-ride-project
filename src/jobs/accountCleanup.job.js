const env = require('../config/env');
const { createPeriodicJob } = require('./periodicJob');
const { cleanupUnverifiedAccounts, formatCleanupResult } = require('../modules/users/unverifiedAccountCleanup.service');

function createAccountCleanupJob({ logger = console } = {}) {
  return createPeriodicJob({
    name: 'Unverified account cleanup',
    intervalMs: env.ACCOUNT_CLEANUP_INTERVAL_MINUTES * 60000,
    initialDelayMs: 60000,
    logger,
    task: async () => {
      const result = await cleanupUnverifiedAccounts();
      logger.log(formatCleanupResult(result));
      return result;
    },
  });
}

module.exports = { createAccountCleanupJob };
