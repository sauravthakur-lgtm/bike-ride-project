const { UniqueConstraintError } = require('sequelize');
const { Vehicle } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { toVehicleView } = require('./vehicle.serializer');

const MAX_VEHICLES_PER_CAPTAIN = 5;

/** A captain registers a vehicle; it starts "pending" until an admin reviews it. */
async function registerVehicle(captainProfile, data) {
  if (!captainProfile || captainProfile.verificationStatus === 'suspended') {
    throw new AppError(403, 'Captain account is suspended');
  }
  if ((await Vehicle.count({ where: { captainId: captainProfile.id } })) >= MAX_VEHICLES_PER_CAPTAIN) {
    throw new AppError(409, `A captain can register at most ${MAX_VEHICLES_PER_CAPTAIN} vehicles`);
  }
  try {
    const vehicle = await Vehicle.create({
      captainId: captainProfile.id,
      type: data.type,
      registrationNumber: data.registrationNumber,
      make: data.make,
      model: data.model,
      color: data.color ?? null,
      manufactureYear: data.manufactureYear ?? null,
    });
    return toVehicleView(vehicle);
  } catch (err) {
    if (err instanceof UniqueConstraintError) throw new AppError(409, 'This registration number is already registered');
    throw err;
  }
}

async function listOwnVehicles(captainProfile) {
  const vehicles = await Vehicle.findAll({ where: { captainId: captainProfile.id }, order: [['createdAt', 'ASC']] });
  return vehicles.map(toVehicleView);
}

module.exports = { registerVehicle, listOwnVehicles, MAX_VEHICLES_PER_CAPTAIN };
