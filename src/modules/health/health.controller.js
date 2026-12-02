const healthService = require('./health.service');
const { success, failure } = require('../../utils/response');

function liveness(req, res) {
  return success(res, { message: 'PahadiRide API is running' });
}

async function readiness(req, res) {
  let status;
  try {
    status = await healthService.checkDatabase();
  } catch (err) {
    console.error('Database health check failed:', err.message);
    return failure(res, { status: 503, message: 'Database is unavailable' });
  }
  if (!status.postgis) return failure(res, { status: 503, message: 'PostGIS is not installed' });
  return success(res, { message: 'Database is reachable', data: status });
}

module.exports = { liveness, readiness };
