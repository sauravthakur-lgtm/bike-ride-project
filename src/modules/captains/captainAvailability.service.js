const { QueryTypes } = require('sequelize');
const env = require('../../config/env');
const { sequelize, CaptainProfile, Vehicle } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { isVehicleEligibleForRides } = require('../vehicles/vehicleTypes');
const { findActiveZoneId } = require('../locations/serviceZone.service');
const { CAPTAIN_ACTIVE_STATUSES } = require('../rides/rideStatus');

const today = () => new Date().toISOString().slice(0, 10);

/** Throws unless the captain is approved and their licence is valid. (Active account: checked by authenticate.) */
function assertCaptainCanWork(profile) {
  if (!profile) throw new AppError(403, 'Captain profile not found');
  if (profile.verificationStatus !== 'verified') throw new AppError(403, 'Captain account is not approved');
  if (!profile.licenceExpiry || profile.licenceExpiry < today()) throw new AppError(403, 'Driving licence has expired');
}

function toAvailabilityView(profile) {
  return {
    isOnline: profile.isOnline,
    lastSeenAt: profile.lastSeenAt ?? null,
    locationUpdatedAt: profile.locationUpdatedAt ?? null,
  };
}

/**
 * Online = available for ride requests near `location`. Requires an approved captain,
 * a valid licence, at least one ride-eligible vehicle and a location inside an active zone.
 * Calling it again while online refreshes the location used for nearby requests.
 */
async function goOnline(userId, { latitude, longitude }) {
  const zoneId = await findActiveZoneId({ latitude, longitude });
  return sequelize.transaction(async (transaction) => {
    const profile = await CaptainProfile.findOne({ where: { userId }, lock: transaction.LOCK.UPDATE, transaction });
    assertCaptainCanWork(profile);
    if (!zoneId) {
      throw new AppError(422, 'Validation failed', [
        { field: 'body', message: 'Your location is outside the PahadiRide service area' },
      ]);
    }
    const vehicles = await Vehicle.findAll({ where: { captainId: profile.id }, transaction });
    if (!vehicles.some((v) => isVehicleEligibleForRides(v))) {
      throw new AppError(409, 'You need an approved vehicle (verified, commercially approved, valid insurance and permit) to go online');
    }
    const now = new Date();
    await profile.update(
      {
        isOnline: true,
        currentLocation: { type: 'Point', coordinates: [longitude, latitude] },
        locationUpdatedAt: now,
        lastSeenAt: now,
      },
      { transaction },
    );
    return toAvailabilityView(profile);
  });
}

/** Always allowed; an active ride continues, but no new requests are offered. */
async function goOffline(userId) {
  const profile = await CaptainProfile.findOne({ where: { userId } });
  if (!profile) throw new AppError(403, 'Captain profile not found');
  await profile.update({ isOnline: false });
  return toAvailabilityView(profile);
}

async function getAvailability(userId) {
  const profile = await CaptainProfile.findOne({ where: { userId } });
  if (!profile) throw new AppError(403, 'Captain profile not found');
  return toAvailabilityView(profile);
}

/** Records that the captain app is connected right now (socket connect/disconnect). */
async function touchPresence(userId) {
  await sequelize.query('UPDATE captain_profiles SET last_seen_at = now() WHERE user_id = :userId AND is_online', {
    replacements: { userId },
  });
}

/**
 * Presence sweep (run periodically):
 * 1. Captains with a live socket are refreshed (`connectedUserIds`).
 * 2. Online captains not seen for CAPTAIN_PRESENCE_GRACE_SECONDS go offline, unless they have an
 *    active ride: a short network drop never takes a working captain offline.
 * 3. Online captains whose account is disabled or no longer approved go offline at once.
 * Returns counts.
 */
async function sweepPresence({ connectedUserIds = [], graceSeconds = env.CAPTAIN_PRESENCE_GRACE_SECONDS } = {}) {
  let refreshed = 0;
  if (connectedUserIds.length) {
    const [, meta] = await sequelize.query(
      'UPDATE captain_profiles SET last_seen_at = now() WHERE is_online AND user_id IN (:ids)',
      { replacements: { ids: connectedUserIds } },
    );
    refreshed = meta.rowCount;
  }
  const stale = await sequelize.query(
    `UPDATE captain_profiles cp SET is_online = FALSE, updated_at = now()
      WHERE cp.is_online
        AND (cp.last_seen_at IS NULL OR cp.last_seen_at < now() - make_interval(secs => :graceSeconds))
        AND NOT EXISTS (SELECT 1 FROM rides r WHERE r.captain_id = cp.id AND r.status IN (:active))
      RETURNING cp.id`,
    { replacements: { graceSeconds, active: CAPTAIN_ACTIVE_STATUSES }, type: QueryTypes.SELECT },
  );
  const blocked = await sequelize.query(
    `UPDATE captain_profiles cp SET is_online = FALSE, updated_at = now()
       FROM users u
      WHERE u.id = cp.user_id AND cp.is_online AND (NOT u.is_active OR cp.verification_status <> 'verified')
      RETURNING cp.id`,
    { type: QueryTypes.SELECT },
  );
  return { refreshed, wentOfflineStale: stale.length, wentOfflineBlocked: blocked.length };
}

module.exports = { assertCaptainCanWork, goOnline, goOffline, getAvailability, touchPresence, sweepPresence, toAvailabilityView };
