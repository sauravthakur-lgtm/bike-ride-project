const http = require('node:http');
const app = require('./app');
const env = require('./config/env');
const { sequelize } = require('./config/database');
const { initSocket, connectedCaptainUserIds } = require('./sockets/socket');
const { createRideMaintenanceJob } = require('./jobs/rideMaintenance.job');
const { getOtpProvider } = require('./modules/auth/otpProviders');
const { getRoutingProvider } = require('./modules/locations/routing');
const { createAccountCleanupJob } = require('./jobs/accountCleanup.job');
require('./database/models');

async function start() {
  // Fail fast: the API is not usable without its database.
  await sequelize.authenticate();
  console.log('PostgreSQL connection established');

  const otpProvider = getOtpProvider();
  console.log(
    `OTP provider: ${otpProvider.name}${otpProvider.isAvailable() ? '' : ' (UNAVAILABLE: OTP requests will return 503)'}`,
  );

  const cleanupJob = env.ACCOUNT_CLEANUP_ENABLED && env.NODE_ENV !== 'test' ? createAccountCleanupJob() : null;
  cleanupJob?.start();
  console.log(
    cleanupJob
      ? `Unverified account cleanup: every ${env.ACCOUNT_CLEANUP_INTERVAL_MINUTES} min, accounts older than ${env.UNVERIFIED_ACCOUNT_TTL_DAYS} days`
      : 'Unverified account cleanup: disabled',
  );

  console.log(`Ride booking: ${env.RIDE_BOOKING_ENABLED ? 'ENABLED' : 'disabled (RIDE_BOOKING_ENABLED=false)'}`);
  const routing = getRoutingProvider();
  console.log(`Routing provider: ${routing.name}${routing.isAvailable() ? '' : ' (UNAVAILABLE: fare estimates will return 503)'}`);

  const server = http.createServer(app);
  const io = initSocket(server);

  const rideJob = env.NODE_ENV !== 'test' ? createRideMaintenanceJob({ connectedCaptainUserIds: () => connectedCaptainUserIds(io) }) : null;
  rideJob?.start();

  server.on('error', (err) => {
    console.error('Server error:', err.message);
    process.exit(1);
  });
  server.listen(env.PORT, () => {
    console.log(`PahadiRide API listening on http://localhost:${env.PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down`);
    io.close(async () => {
      await cleanupJob?.stop();
      await rideJob?.stop();
      await sequelize.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
