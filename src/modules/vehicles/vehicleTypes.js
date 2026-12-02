const VEHICLE_TYPES = ['bike', 'scooty', 'car'];

/**
 * A vehicle may carry passengers only when it is active, verified by an admin and
 * approved for commercial use with insurance and permit valid on `today` (YYYY-MM-DD).
 */
function isVehicleEligibleForRides(vehicle, today = new Date().toISOString().slice(0, 10)) {
  return Boolean(
    vehicle &&
      vehicle.isActive &&
      vehicle.verificationStatus === 'verified' &&
      vehicle.isCommercialApproved &&
      vehicle.insuranceExpiry >= today &&
      vehicle.permitExpiry >= today,
  );
}

module.exports = { VEHICLE_TYPES, isVehicleEligibleForRides };
