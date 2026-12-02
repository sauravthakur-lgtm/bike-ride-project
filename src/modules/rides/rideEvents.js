const { EventEmitter } = require('node:events');

/**
 * Ride lifecycle notifications, delivered by the Socket.IO layer to private rooms only:
 * the ride's customer, its assigned captain (if any) and admins.
 * Payloads are minimal; clients fetch details with GET /api/v1/rides/{rideId}.
 */
const rideEvents = new EventEmitter();

function announceRideEvent({ event, ride, captainUserId = null, transaction }) {
  const payload = {
    rideId: ride.id,
    reference: ride.reference,
    status: ride.status,
    vehicleType: ride.vehicleType,
    occurredAt: new Date().toISOString(),
  };
  if (ride.status === 'cancelled') payload.cancellation = { by: ride.cancelledBy, reason: ride.cancellationReason ?? null };
  const notification = {
    event,
    payload,
    recipients: [ride.customerId, captainUserId].filter(Boolean),
    customerId: ride.customerId,
    captainUserId,
  };
  const emit = () => rideEvents.emit('notify', notification);
  // Only announce what was committed.
  if (transaction) transaction.afterCommit(emit);
  else emit();
}

module.exports = { rideEvents, announceRideEvent };
