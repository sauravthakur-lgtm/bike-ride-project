const { isVehicleEligibleForRides } = require('./vehicleTypes');

/** Vehicle as seen by its captain or an admin. */
function toVehicleView(vehicle) {
  return {
    id: vehicle.id,
    type: vehicle.type,
    registrationNumber: vehicle.registrationNumber,
    make: vehicle.make,
    model: vehicle.model,
    color: vehicle.color ?? null,
    manufactureYear: vehicle.manufactureYear ?? null,
    verificationStatus: vehicle.verificationStatus,
    rejectionReason: vehicle.rejectionReason ?? null,
    insuranceExpiry: vehicle.insuranceExpiry ?? null,
    permitNumber: vehicle.permitNumber ?? null,
    permitExpiry: vehicle.permitExpiry ?? null,
    isCommercialApproved: vehicle.isCommercialApproved,
    isActive: vehicle.isActive,
    eligibleForRides: isVehicleEligibleForRides(vehicle),
    reviewedAt: vehicle.reviewedAt ?? null,
    createdAt: vehicle.createdAt,
  };
}

module.exports = { toVehicleView };
