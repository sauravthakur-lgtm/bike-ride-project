const crypto = require('node:crypto');
const { Op, QueryTypes, UniqueConstraintError } = require('sequelize');
const env = require('../../config/env');
const { sequelize, Ride, RideStatusEvent, CaptainProfile, Vehicle } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { assertTripDistance, findTripZones } = require('./tripChecks');
const { consumeQuote } = require('../pricing/fareQuote.service');
const { assertCaptainCanWork } = require('../captains/captainAvailability.service');
const { isVehicleEligibleForRides } = require('../vehicles/vehicleTypes');
const { announceRideEvent } = require('./rideEvents');
const { toRideView } = require('./ride.serializer');
const { CAPTAIN_ACTIVE_STATUSES, TRANSITIONS, STATUS_TIMESTAMP, checkTransition } = require('./rideStatus');

const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symbols, no 0/O or 1/I
const RIDE_NOT_FOUND = 'Ride not found';

/** "PR-" + 8 random symbols (40 bits). Uniform because 256 is a multiple of 32. */
function generateRideReference() {
  return `PR-${[...crypto.randomBytes(8)].map((b) => REFERENCE_ALPHABET[b % 32]).join('')}`;
}

const detailIncludes = () => [
  { association: 'customer', attributes: ['id', 'fullName'] },
  { association: 'captain', attributes: ['id', 'userId'], include: [{ association: 'user', attributes: ['id', 'fullName'] }] },
  { association: 'vehicle', attributes: ['id', 'type', 'make', 'model', 'color', 'registrationNumber'] },
];

/** Whether `user` may see the ride: its customer, its assigned captain, or an admin. */
function canAccess(user, ride) {
  if (user.role === 'admin') return true;
  if (user.role === 'customer') return ride.customerId === user.id;
  if (user.role === 'captain') return Boolean(ride.captainId && ride.captainId === user.captainProfile?.id);
  return false;
}

async function loadRideView(rideId, user) {
  const include = detailIncludes();
  if (user.role === 'admin') include.push({ association: 'statusEvents' });
  const ride = await Ride.findByPk(rideId, {
    include,
    order: user.role === 'admin' ? [[{ model: RideStatusEvent, as: 'statusEvents' }, 'createdAt', 'ASC']] : undefined,
  });
  // 404 rather than 403, so ride ids cannot be probed.
  if (!ride || !canAccess(user, ride)) throw new AppError(404, RIDE_NOT_FOUND);
  return toRideView(ride, user.role);
}

async function captainUserIdFor(captainId, transaction) {
  if (!captainId) return null;
  const profile = await CaptainProfile.findByPk(captainId, { attributes: ['userId'], transaction });
  return profile?.userId ?? null;
}

/**
 * Customer requests a ride with a fare quote from POST /rides/estimate. Server sets ids, status,
 * timestamps and the fare (from the quote, which is consumed in the same transaction).
 * Both points must still be in active zones.
 */
async function createRide(customer, { vehicleType, pickup, destination, quoteId }) {
  if (!env.RIDE_BOOKING_ENABLED) throw new AppError(503, 'Ride booking is not available yet');
  assertTripDistance(pickup, destination);
  const { pickupZone } = await findTripZones(pickup, destination);

  for (let attempt = 1; ; attempt += 1) {
    try {
      const rideId = await sequelize.transaction(async (transaction) => {
        const fare = await consumeQuote({ customer, quoteId, vehicleType, pickup, destination }, transaction);
        const now = new Date();
        const ride = await Ride.create(
          {
            reference: generateRideReference(),
            customerId: customer.id,
            vehicleType,
            status: 'searching',
            pickupLocation: { type: 'Point', coordinates: [pickup.longitude, pickup.latitude] },
            pickupAddress: pickup.address,
            destinationLocation: { type: 'Point', coordinates: [destination.longitude, destination.latitude] },
            destinationAddress: destination.address,
            pickupZoneId: pickupZone.id,
            requestedAt: now,
            ...fare,
          },
          { transaction },
        );
        await RideStatusEvent.create(
          { rideId: ride.id, fromStatus: null, toStatus: 'searching', actorRole: 'customer', actorUserId: customer.id },
          { transaction },
        );
        announceRideEvent({ event: 'ride:requested', ride, transaction });
        return ride.id;
      });
      return loadRideView(rideId, customer);
    } catch (err) {
      if (!(err instanceof UniqueConstraintError)) throw err;
      const constraint = err.parent?.constraint;
      if (constraint === 'rides_one_active_per_customer') throw new AppError(409, 'You already have an active ride');
      if (constraint !== 'rides_reference_key' || attempt >= 3) throw err;
    }
  }
}

/** Customer: own rides. Captain: rides assigned to them. Newest first. */
async function listRides(user, { status, limit, offset }) {
  const where = {};
  if (user.role === 'customer') where.customerId = user.id;
  else if (user.role === 'captain') where.captainId = user.captainProfile?.id ?? null;
  if (status) where.status = status;
  const rides = await Ride.findAll({ where, include: detailIncludes(), order: [['requestedAt', 'DESC']], limit, offset });
  return rides.map((r) => toRideView(r, user.role));
}

async function listRidesForAdmin({ status, limit, offset }) {
  const rides = await Ride.findAll({
    where: status ? { status } : {},
    include: detailIncludes(),
    order: [['requestedAt', 'DESC']],
    limit,
    offset,
  });
  return rides.map((r) => toRideView(r, 'admin'));
}

const getRide = (user, rideId) => loadRideView(rideId, user);

/**
 * Searching rides an online, approved captain could take: matching one of their eligible
 * vehicle types, with pickup within RIDE_REQUEST_RADIUS_METERS of their last known location.
 * No customer details are included.
 */
async function listAvailableRides(user) {
  const profile = await CaptainProfile.findOne({ where: { userId: user.id } });
  assertCaptainCanWork(profile);
  if (!profile.isOnline) throw new AppError(409, 'Go online to see ride requests');
  const vehicles = await Vehicle.findAll({ where: { captainId: profile.id } });
  const types = [...new Set(vehicles.filter((v) => isVehicleEligibleForRides(v)).map((v) => v.type))];
  if (!types.length) return [];

  const rows = await sequelize.query(
    `SELECT r.id, r.reference, r.vehicle_type, r.pickup_address, r.destination_address, r.requested_at,
            r.estimated_fare, r.currency,
            ST_Y(r.pickup_location::geometry) AS pickup_lat, ST_X(r.pickup_location::geometry) AS pickup_lon,
            ST_Y(r.destination_location::geometry) AS dest_lat, ST_X(r.destination_location::geometry) AS dest_lon,
            round(ST_Distance(r.pickup_location, cp.current_location))::int AS to_pickup,
            round(ST_Distance(r.pickup_location, r.destination_location))::int AS trip
       FROM rides r
       JOIN captain_profiles cp ON cp.id = :captainId
      WHERE r.status = 'searching'
        AND r.vehicle_type IN (:types)
        AND ST_DWithin(r.pickup_location, cp.current_location, :radius)
      ORDER BY ST_Distance(r.pickup_location, cp.current_location), r.requested_at
      LIMIT 20`,
    { replacements: { captainId: profile.id, types, radius: env.RIDE_REQUEST_RADIUS_METERS }, type: QueryTypes.SELECT },
  );
  return rows.map((r) => ({
    id: r.id,
    reference: r.reference,
    vehicleType: r.vehicle_type,
    pickup: { latitude: r.pickup_lat, longitude: r.pickup_lon, address: r.pickup_address },
    destination: { latitude: r.dest_lat, longitude: r.dest_lon, address: r.destination_address },
    distanceToPickupMeters: r.to_pickup,
    tripDistanceMeters: r.trip,
    estimatedFare: r.estimated_fare ?? null,
    currency: r.currency ?? null,
    requestedAt: r.requested_at,
  }));
}

/**
 * Captain accepts a searching ride. Locks the captain's profile (one acceptance at a time
 * per captain) and the ride row (one captain per ride), then re-checks everything.
 */
async function acceptRide(user, rideId, { vehicleId } = {}) {
  try {
    await sequelize.transaction(async (transaction) => {
      const profile = await CaptainProfile.findOne({ where: { userId: user.id }, lock: transaction.LOCK.UPDATE, transaction });
      assertCaptainCanWork(profile);
      if (!profile.isOnline) throw new AppError(409, 'Go online before accepting rides');

      const ride = await Ride.findByPk(rideId, { lock: transaction.LOCK.UPDATE, transaction });
      if (!ride) throw new AppError(404, RIDE_NOT_FOUND);
      if (ride.status !== 'searching') throw new AppError(409, 'This ride is no longer available');

      if (await Ride.count({ where: { captainId: profile.id, status: CAPTAIN_ACTIVE_STATUSES }, transaction })) {
        throw new AppError(409, 'You already have an active ride');
      }

      const candidates = (await Vehicle.findAll({ where: { captainId: profile.id, type: ride.vehicleType }, transaction })).filter(
        (v) => isVehicleEligibleForRides(v),
      );
      let vehicle;
      if (vehicleId) {
        vehicle = candidates.find((v) => v.id === vehicleId);
        if (!vehicle) {
          throw new AppError(422, 'Validation failed', [
            { field: 'body.vehicleId', message: `vehicleId must be one of your approved ${ride.vehicleType} vehicles` },
          ]);
        }
      } else {
        if (!candidates.length) throw new AppError(409, `You have no approved ${ride.vehicleType} vehicle for this ride`);
        if (candidates.length > 1) {
          throw new AppError(422, 'Validation failed', [{ field: 'body.vehicleId', message: 'vehicleId is required: you have several eligible vehicles' }]);
        }
        [vehicle] = candidates;
      }

      const [{ near }] = await sequelize.query(
        `SELECT COALESCE(ST_DWithin(r.pickup_location, cp.current_location, :radius), FALSE) AS near
           FROM rides r, captain_profiles cp WHERE r.id = :rideId AND cp.id = :captainId`,
        { replacements: { rideId, captainId: profile.id, radius: env.RIDE_REQUEST_RADIUS_METERS }, type: QueryTypes.SELECT, transaction },
      );
      if (!near) throw new AppError(409, 'This ride is outside your pickup radius');

      const now = new Date();
      await ride.update({ status: 'accepted', captainId: profile.id, vehicleId: vehicle.id, acceptedAt: now }, { transaction });
      await RideStatusEvent.create(
        { rideId: ride.id, fromStatus: 'searching', toStatus: 'accepted', actorRole: 'captain', actorUserId: user.id },
        { transaction },
      );
      announceRideEvent({ event: 'ride:accepted', ride, captainUserId: user.id, transaction });
    });
  } catch (err) {
    // Backstop for the one-active-ride-per-captain unique index.
    if (err instanceof UniqueConstraintError && err.parent?.constraint === 'rides_one_active_per_captain') {
      throw new AppError(409, 'You already have an active ride');
    }
    throw err;
  }
  return loadRideView(rideId, user);
}

/**
 * Applies a lifecycle action (arrive, start, complete, cancel) after checking access,
 * the actor's role and the current status. Every change is stored in ride_status_events.
 * Admin actions and captain cancellations need a reason (audit).
 */
async function transitionRide(user, rideId, action, { reason } = {}) {
  const role = user.role;
  await sequelize.transaction(async (transaction) => {
    const ride = await Ride.findByPk(rideId, { lock: transaction.LOCK.UPDATE, transaction });
    if (!ride || !canAccess(user, ride)) throw new AppError(404, RIDE_NOT_FOUND);

    const verdict = checkTransition(action, role, ride.status);
    if (verdict === 'forbidden_actor') throw new AppError(403, `A ${role} cannot ${action} a ride`);
    if (verdict === 'invalid_state') throw new AppError(409, `Cannot ${action} a ride that is ${ride.status.replace('_', ' ')}`);
    if (role === 'captain') {
      const profile = await CaptainProfile.findByPk(ride.captainId, { transaction });
      if (profile.verificationStatus !== 'verified') throw new AppError(403, 'Captain account is not approved');
    }
    if (!reason && (role === 'admin' || (role === 'captain' && action === 'cancel'))) {
      throw new AppError(422, 'Validation failed', [{ field: 'body.reason', message: 'reason is required' }]);
    }

    const from = ride.status;
    const to = TRANSITIONS[action].to;
    const now = new Date();
    const changes = { status: to, [STATUS_TIMESTAMP[to]]: now };
    if (to === 'cancelled') Object.assign(changes, { cancelledBy: role, cancelledByUserId: user.id, cancellationReason: reason ?? null });
    if (to === 'completed') Object.assign(changes, finalFareChanges(ride, now));
    await ride.update(changes, { transaction });
    await RideStatusEvent.create(
      { rideId: ride.id, fromStatus: from, toStatus: to, actorRole: role, actorUserId: user.id, reason: reason ?? null },
      { transaction },
    );
    announceRideEvent({
      event: to === 'cancelled' ? 'ride:cancelled' : 'ride:status:updated',
      ride,
      captainUserId: await captainUserIdFor(ride.captainId, transaction),
      transaction,
    });
  });
  return loadRideView(rideId, user);
}

/**
 * Final fare at completion. There is no trusted measured trip distance or duration (only the
 * latest GPS position is stored), so the final fare is the agreed quote. Set once, in the same
 * update as the status change; the database refuses any later change.
 */
function finalFareChanges(ride, now) {
  if (ride.estimatedFare == null || ride.finalFare != null) return {};
  return { finalFare: ride.estimatedFare, fareFinalizedAt: now, fareFinalizationBasis: 'quote' };
}

/** System: cancel rides nobody accepted within RIDE_SEARCH_TIMEOUT_MINUTES. Returns the count. */
async function expireUnmatchedRides({ timeoutMinutes = env.RIDE_SEARCH_TIMEOUT_MINUTES } = {}) {
  const cutoff = new Date(Date.now() - timeoutMinutes * 60000);
  return sequelize.transaction(async (transaction) => {
    const rides = await Ride.findAll({
      where: { status: { [Op.in]: ['requested', 'searching'] }, requestedAt: { [Op.lt]: cutoff } },
      lock: transaction.LOCK.UPDATE,
      skipLocked: true,
      limit: 500,
      transaction,
    });
    const reason = 'No captain accepted the ride in time';
    for (const ride of rides) {
      const from = ride.status;
      await ride.update({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: 'system', cancellationReason: reason }, { transaction });
      await RideStatusEvent.create(
        { rideId: ride.id, fromStatus: from, toStatus: 'cancelled', actorRole: 'system', reason },
        { transaction },
      );
      announceRideEvent({ event: 'ride:cancelled', ride, transaction });
    }
    return rides.length;
  });
}

module.exports = {
  finalFareChanges,
  generateRideReference,
  canAccess,
  createRide,
  listRides,
  listRidesForAdmin,
  getRide,
  listAvailableRides,
  acceptRide,
  transitionRide,
  expireUnmatchedRides,
};
