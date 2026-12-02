const env = require('../config/env');
const { createPeriodicJob } = require('./periodicJob');
const { expireUnmatchedRides } = require('../modules/rides/ride.service');
const { sweepPresence } = require('../modules/captains/captainAvailability.service');
const { purgeExpiredQuotes } = require('../modules/pricing/fareQuote.service');

/** Cancels rides nobody accepted in time and applies the captain presence rules. Logs counts only. */
function createRideMaintenanceJob({ connectedCaptainUserIds, logger = console }) {
  const intervalMs = env.RIDE_MAINTENANCE_INTERVAL_SECONDS * 1000;
  return createPeriodicJob({
    name: 'Ride maintenance',
    intervalMs,
    initialDelayMs: intervalMs,
    logger,
    task: async () => {
      const expiredRides = await expireUnmatchedRides();
      const presence = await sweepPresence({ connectedUserIds: await connectedCaptainUserIds() });
      const purgedQuotes = await purgeExpiredQuotes();
      if (expiredRides || presence.wentOfflineStale || presence.wentOfflineBlocked) {
        logger.log(
          `Ride maintenance: expired rides=${expiredRides} captains offline (disconnected)=${presence.wentOfflineStale} ` +
            `(blocked)=${presence.wentOfflineBlocked}`,
        );
      }
      return { status: 'completed', expiredRides, purgedQuotes, ...presence };
    },
  });
}

module.exports = { createRideMaintenanceJob };
