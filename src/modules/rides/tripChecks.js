const env = require('../../config/env');
const { AppError } = require('../../utils/appError');
const { distanceMeters } = require('../locations/captainLocationGuard');
const { findActiveZone } = require('../locations/serviceZone.service');

/** Straight-line distance limits shared by fare estimates and ride requests. */
function assertTripDistance(pickup, destination) {
  const trip = distanceMeters(pickup, destination);
  if (trip < env.RIDE_MIN_DISTANCE_METERS) {
    throw new AppError(422, 'Validation failed', [{ field: 'body.destination', message: 'destination is too close to the pickup point' }]);
  }
  if (trip > env.RIDE_MAX_DISTANCE_METERS) {
    throw new AppError(422, 'Validation failed', [{ field: 'body.destination', message: 'destination is too far from the pickup point' }]);
  }
}

/** Both ends must lie in active service zones; returns { pickupZone, destinationZone }. */
async function findTripZones(pickup, destination, transaction) {
  const pickupZone = await findActiveZone(pickup, transaction);
  const destinationZone = await findActiveZone(destination, transaction);
  const outside = [
    !pickupZone && { field: 'body.pickup', message: 'pickup is outside the PahadiRide service area' },
    !destinationZone && { field: 'body.destination', message: 'destination is outside the PahadiRide service area' },
  ].filter(Boolean);
  if (outside.length) throw new AppError(422, 'Location not serviceable', outside);
  return { pickupZone, destinationZone };
}

module.exports = { assertTripDistance, findTripZones };
