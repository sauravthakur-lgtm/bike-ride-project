const toPoint = (geo) => (geo?.coordinates ? { latitude: geo.coordinates[1], longitude: geo.coordinates[0] } : null);

/**
 * Ride as seen by `viewerRole`. Customers see their captain's name and vehicle;
 * captains see the customer's name; admins also see ids and the status history.
 * Never includes phone numbers, emails or other account data.
 */
function toRideView(ride, viewerRole) {
  const view = {
    id: ride.id,
    reference: ride.reference,
    status: ride.status,
    vehicleType: ride.vehicleType,
    pickup: { ...toPoint(ride.pickupLocation), address: ride.pickupAddress },
    destination: { ...toPoint(ride.destinationLocation), address: ride.destinationAddress },
    requestedAt: ride.requestedAt,
    acceptedAt: ride.acceptedAt ?? null,
    arrivingAt: ride.arrivingAt ?? null,
    startedAt: ride.startedAt ?? null,
    completedAt: ride.completedAt ?? null,
    cancelledAt: ride.cancelledAt ?? null,
    cancellation: ride.status === 'cancelled' ? { by: ride.cancelledBy, reason: ride.cancellationReason ?? null } : null,
    fare:
      ride.estimatedFare == null
        ? null
        : {
            currency: ride.currency,
            estimatedFare: ride.estimatedFare,
            finalFare: ride.finalFare ?? null,
            finalizedAt: ride.fareFinalizedAt ?? null,
            finalizationBasis: ride.fareFinalizationBasis ?? null,
            pricingVersion: ride.pricingVersion,
            distanceMeters: ride.routeDistanceMeters,
            durationSeconds: ride.routeDurationSeconds,
            hillRoute: ride.hillRoute,
            breakdown: ride.fareBreakdown,
          },
  };
  if (viewerRole !== 'captain' && ride.captain) {
    view.captain = {
      fullName: ride.captain.user?.fullName ?? null,
      vehicle: ride.vehicle
        ? {
            type: ride.vehicle.type,
            make: ride.vehicle.make,
            model: ride.vehicle.model,
            color: ride.vehicle.color ?? null,
            registrationNumber: ride.vehicle.registrationNumber,
          }
        : null,
    };
  }
  if (viewerRole !== 'customer' && ride.customer) view.customer = { fullName: ride.customer.fullName };
  if (viewerRole === 'admin') {
    Object.assign(view, {
      customerId: ride.customerId,
      captainId: ride.captainId ?? null,
      vehicleId: ride.vehicleId ?? null,
      pickupZoneId: ride.pickupZoneId ?? null,
    });
    if (ride.statusEvents) {
      view.statusHistory = ride.statusEvents.map((e) => ({
        from: e.fromStatus,
        to: e.toStatus,
        actorRole: e.actorRole,
        actorUserId: e.actorUserId,
        reason: e.reason,
        at: e.createdAt,
      }));
    }
  }
  return view;
}

module.exports = { toRideView, toPoint };
