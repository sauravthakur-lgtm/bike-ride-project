const Joi = require('joi');
const env = require('../config/env');
const { rideEvents } = require('../modules/rides/rideEvents');
const { captainLocationUpdate } = require('../modules/locations/location.validation');
const tracking = require('../modules/locations/rideTracking.service');

/**
 * Live GPS tracking over the authenticated Socket.IO connection (see docs/realtime.md).
 *
 * Client -> server (each takes an optional acknowledgement callback):
 *   ride:location:subscribe   { rideId, reason? }   customer (own ride) or authorised admin (reason)
 *   ride:location:unsubscribe { rideId }
 *   captain:location:update   { rideId, latitude, longitude, accuracy?, heading?, speed?, recordedAt }
 * Server -> client:
 *   ride:location:updated  { rideId, latitude, longitude, accuracy, heading, speed, recordedAt }  (ride room only)
 *   ride:tracking:stopped  { rideId, status }  when the ride completes or is cancelled
 *   ride:tracking:error    { event, code, message, rideId? }  only when no callback was given
 *   captain:location:ack   { rideId, recordedAt }               only when no callback was given
 *
 * Rooms `ride:<rideId>:tracking` are joined only by the server after a database check.
 */
const MAX_TRACKED_RIDES_PER_SOCKET = 5;
const subscribeSchema = Joi.object({
  rideId: Joi.string().guid({ version: 'uuidv4' }).required(),
  reason: Joi.string().trim().min(3).max(300),
});
const unsubscribeSchema = Joi.object({ rideId: Joi.string().guid({ version: 'uuidv4' }).required() });

const trackedRideCount = (socket) => [...socket.rooms].filter((r) => r.startsWith('ride:') && r.endsWith(':tracking')).length;
const invalid = (error) => ({
  ok: false,
  code: 'INVALID_PAYLOAD',
  message: error.details[0].message,
  errors: error.details.map((d) => ({ field: d.path.join('.'), message: d.message })),
});

function createRideTracking(io, { logger = console } = {}) {
  const guard = tracking.createLocationGuard();
  const rides = tracking.createRideAccessCache();
  const lastLocations = new Map(); // rideId -> last broadcast payload (in memory only)

  /** Runs a handler and always answers: via the callback, or with an event if there is none. */
  const handle = (socket, event, limiter, fn) => async (payload, ack) => {
    let result;
    try {
      result = limiter() ? await fn(payload) : { ok: false, code: 'RATE_LIMITED', message: 'Too many tracking events' };
    } catch (err) {
      logger.error(`Tracking ${event} failed: ${err.name}: ${err.message}`);
      result = { ok: false, code: 'UNAVAILABLE', message: 'Tracking is temporarily unavailable' };
    }
    if (typeof ack === 'function') return ack(result);
    if (!result.ok) socket.emit('ride:tracking:error', { event, ...result });
    else if (event === 'captain:location:update') socket.emit('captain:location:ack', { rideId: result.rideId, recordedAt: result.recordedAt });
    return undefined;
  };

  function registerSocket(socket) {
    const user = { id: socket.data.user.id, role: socket.data.user.role };
    const limiter = tracking.createEventLimiter();

    socket.on(
      'ride:location:subscribe',
      handle(socket, 'ride:location:subscribe', limiter, async (payload) => {
        const { value, error } = subscribeSchema.validate(payload ?? {});
        if (error) return invalid(error);
        const ride = await rides.get(value.rideId);
        const decision = tracking.decideSubscription(user, ride, { reason: value.reason });
        if (!decision.ok) return { ...decision, rideId: value.rideId };

        const room = tracking.trackingRoom(ride.id);
        if (!socket.rooms.has(room)) {
          if (trackedRideCount(socket) >= MAX_TRACKED_RIDES_PER_SOCKET) {
            return { ok: false, code: 'TOO_MANY_SUBSCRIPTIONS', message: 'Too many tracked rides on this connection', rideId: ride.id };
          }
          socket.join(room); // joining an existing room is a no-op, so repeats never duplicate
        }
        if (user.role === 'admin') {
          const reason = value.reason.replace(/[\r\n]+/g, ' ');
          logger.log(`Admin live tracking access: admin=${user.id} ride=${ride.id} reason="${reason}"`);
        }
        // Only a recent position is offered on (re)subscribe; it carries its own recordedAt.
        const last = lastLocations.get(ride.id);
        const fresh = last && Date.now() - Date.parse(last.recordedAt) <= env.LOCATION_MAX_AGE_SECONDS * 1000;
        return { ok: true, rideId: ride.id, status: ride.status, lastLocation: fresh ? last : null };
      }),
    );

    socket.on(
      'ride:location:unsubscribe',
      handle(socket, 'ride:location:unsubscribe', limiter, async (payload) => {
        const { value, error } = unsubscribeSchema.validate(payload ?? {});
        if (error) return invalid(error);
        socket.leave(tracking.trackingRoom(value.rideId));
        return { ok: true, rideId: value.rideId };
      }),
    );

    socket.on(
      'captain:location:update',
      handle(socket, 'captain:location:update', limiter, async (payload) => {
        if (user.role !== 'captain') return { ok: false, code: 'NOT_ALLOWED', message: 'Only captains can publish locations' };
        const { value: fix, error } = captainLocationUpdate.validate(payload ?? {});
        if (error) return invalid(error);

        const ride = await rides.get(fix.rideId);
        const decision = tracking.decideCaptainUpdate(user, ride);
        if (!decision.ok) return { ...decision, rideId: fix.rideId };

        // Rate, staleness, ordering and plausibility (state survives reconnects, so queued
        // fixes sent after a reconnect are rejected as STALE or OUT_OF_ORDER).
        const verdict = guard.check(user.id, fix);
        if (!verdict.ok) return { ok: false, code: verdict.code, message: `Location rejected: ${verdict.code}`, rideId: ride.id };

        const location = tracking.toLocationPayload(ride.id, fix);
        lastLocations.set(ride.id, location);
        // Volatile: a slow subscriber drops intermediate fixes instead of buffering them.
        io.to(tracking.trackingRoom(ride.id)).volatile.emit('ride:location:updated', location);

        if (verdict.persist) {
          // Not awaited: database latency never delays delivery.
          tracking
            .persistCaptainLocation(ride.captainId, fix)
            .catch((err) => logger.error(`Saving captain location failed: ${err.name}: ${err.message}`));
        }
        return { ok: true, rideId: ride.id, recordedAt: location.recordedAt };
      }),
    );
  }

  const onRideEvent = ({ event, payload, customerId, captainUserId }) => {
    const { rideId, status } = payload;
    rides.invalidate(rideId);
    const room = tracking.trackingRoom(rideId);
    if (event === 'ride:accepted' && customerId) {
      // The customer's connected apps start receiving the captain's location straight away.
      io.in(`user:${customerId}`).socketsJoin(room);
    }
    if (status === 'completed' || status === 'cancelled') {
      io.to(room).emit('ride:tracking:stopped', { rideId, status });
      io.in(room).socketsLeave(room);
      lastLocations.delete(rideId);
      if (captainUserId) guard.forget(captainUserId);
    }
  };
  rideEvents.on('notify', onRideEvent);

  const pruneTimer = setInterval(() => {
    rides.prune();
    const cutoff = Date.now() - env.LOCATION_MAX_AGE_SECONDS * 1000 * 20;
    for (const [rideId, loc] of lastLocations) if (Date.parse(loc.recordedAt) < cutoff) lastLocations.delete(rideId);
  }, 60000);
  pruneTimer.unref();

  return {
    registerSocket,
    close() {
      rideEvents.off('notify', onRideEvent);
      clearInterval(pruneTimer);
    },
  };
}

module.exports = { createRideTracking, MAX_TRACKED_RIDES_PER_SOCKET };
