const { QueryTypes } = require('sequelize');
const env = require('../../config/env');
const { sequelize } = require('../../database/models');
const { CAPTAIN_ACTIVE_STATUSES } = require('../rides/rideStatus');
const { CaptainLocationGuard } = require('./captainLocationGuard');

/** Live tracking runs only while a captain is assigned and the trip is not over. */
const TRACKABLE_STATUSES = CAPTAIN_ACTIVE_STATUSES; // accepted, arriving, in_progress

const trackingRoom = (rideId) => `ride:${rideId}:tracking`;

const deny = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });
const RIDE_NOT_FOUND = deny('RIDE_NOT_FOUND', 'Ride not found');
const notActive = (status) => deny('TRACKING_NOT_ACTIVE', `Live tracking is not available for a ${status.replace('_', ' ')} ride`, { status });

/**
 * Who may receive a ride's live location:
 *   customer: only their own ride;
 *   admin:    only when ADMIN_LIVE_TRACKING_ENABLED is on AND a reason is given (the access is logged);
 *   others:   never (captains send locations, they do not subscribe).
 * Rides the user may not see are reported as not found, so ride ids cannot be probed.
 */
function decideSubscription(user, ride, { reason, adminTrackingEnabled = env.ADMIN_LIVE_TRACKING_ENABLED } = {}) {
  if (user.role === 'admin') {
    if (!adminTrackingEnabled) return deny('NOT_ALLOWED', 'Admin live tracking is disabled');
    if (!reason) return deny('NOT_ALLOWED', 'A reason is required for admin live tracking');
    if (!ride) return RIDE_NOT_FOUND;
  } else if (user.role === 'customer') {
    if (!ride || ride.customerId !== user.id) return RIDE_NOT_FOUND;
  } else {
    return deny('NOT_ALLOWED', 'Only the ride customer can subscribe to live tracking');
  }
  if (!TRACKABLE_STATUSES.includes(ride.status)) return notActive(ride.status);
  return { ok: true };
}

/** A location may be published only by the ride's assigned, approved, active captain while the ride is trackable. */
function decideCaptainUpdate(user, ride) {
  if (user.role !== 'captain') return deny('NOT_ALLOWED', 'Only captains can publish locations');
  if (!ride || ride.captainUserId !== user.id) return RIDE_NOT_FOUND;
  if (!ride.captainActive || ride.captainStatus !== 'verified') return deny('NOT_ALLOWED', 'Captain account is not approved');
  if (!TRACKABLE_STATUSES.includes(ride.status)) return notActive(ride.status);
  return { ok: true };
}

/** The only location fields ever sent to subscribers. */
function toLocationPayload(rideId, fix) {
  return {
    rideId,
    latitude: fix.latitude,
    longitude: fix.longitude,
    accuracy: fix.accuracy ?? null,
    heading: fix.heading ?? null,
    speed: fix.speed ?? null,
    recordedAt: new Date(fix.recordedAt).toISOString(),
  };
}

function createLocationGuard(overrides = {}) {
  return new CaptainLocationGuard({
    minIntervalMs: env.LOCATION_MIN_INTERVAL_MS,
    maxAgeMs: env.LOCATION_MAX_AGE_SECONDS * 1000,
    maxFutureSkewMs: env.LOCATION_MAX_FUTURE_SKEW_SECONDS * 1000,
    maxSpeedMps: env.LOCATION_MAX_SPEED_MPS,
    persistIntervalMs: env.LOCATION_PERSIST_INTERVAL_SECONDS * 1000,
    persistDistanceMeters: env.LOCATION_PERSIST_DISTANCE_METERS,
    ...overrides,
  });
}

/** Fixed-window counter per socket, so floods are refused before touching the database. */
function createEventLimiter({ limit = env.TRACKING_EVENTS_PER_MINUTE, windowMs = 60000, now = () => Date.now() } = {}) {
  let windowStart = now();
  let count = 0;
  return () => {
    const t = now();
    if (t - windowStart >= windowMs) {
      windowStart = t;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}

/** Authorization facts for a ride, straight from the database. */
async function loadRideAccess(rideId) {
  const [row] = await sequelize.query(
    `SELECT r.id, r.status, r.customer_id, r.captain_id, cp.user_id AS captain_user_id,
            cp.verification_status AS captain_status, u.is_active AS captain_active
       FROM rides r
       LEFT JOIN captain_profiles cp ON cp.id = r.captain_id
       LEFT JOIN users u ON u.id = cp.user_id
      WHERE r.id = :rideId`,
    { replacements: { rideId }, type: QueryTypes.SELECT },
  );
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    customerId: row.customer_id,
    captainId: row.captain_id,
    captainUserId: row.captain_user_id,
    captainStatus: row.captain_status,
    captainActive: row.captain_active,
  };
}

/**
 * Short-lived cache of ride access facts, so a captain sending a fix every few seconds
 * does not cost a query each time. Every ride lifecycle event invalidates its entry
 * immediately (same process), so a completed or cancelled ride stops at once;
 * the TTL only bounds staleness from changes made outside this process.
 */
function createRideAccessCache({ ttlMs = 10000, load = loadRideAccess, now = () => Date.now() } = {}) {
  const entries = new Map();
  return {
    async get(rideId) {
      const hit = entries.get(rideId);
      if (hit && now() - hit.at < ttlMs) return hit.ride;
      const ride = await load(rideId);
      if (ride) entries.set(rideId, { ride, at: now() });
      else entries.delete(rideId);
      return ride;
    },
    peek: (rideId) => entries.get(rideId)?.ride ?? null,
    invalidate: (rideId) => entries.delete(rideId),
    prune() {
      for (const [id, hit] of entries) if (now() - hit.at >= ttlMs) entries.delete(id);
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Stores the captain's latest position (the existing captain_profiles.current_location).
 * The WHERE clause ignores a fix older than the stored one, so writes can never move a
 * captain back in time. No history is kept.
 */
async function persistCaptainLocation(captainId, fix) {
  await sequelize.query(
    `UPDATE captain_profiles
        SET current_location = ST_SetSRID(ST_MakePoint(:longitude, :latitude), 4326)::geography,
            location_updated_at = :recordedAt, last_seen_at = now(), updated_at = now()
      WHERE id = :captainId AND (location_updated_at IS NULL OR location_updated_at < :recordedAt)`,
    { replacements: { captainId, latitude: fix.latitude, longitude: fix.longitude, recordedAt: new Date(fix.recordedAt) } },
  );
}

module.exports = {
  TRACKABLE_STATUSES,
  trackingRoom,
  decideSubscription,
  decideCaptainUpdate,
  toLocationPayload,
  createLocationGuard,
  createEventLimiter,
  loadRideAccess,
  createRideAccessCache,
  persistCaptainLocation,
};
