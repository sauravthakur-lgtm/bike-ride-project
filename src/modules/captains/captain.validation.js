const Joi = require('joi');
const { VEHICLE_TYPES } = require('../vehicles/vehicleTypes');
const rideValidation = require('../rides/ride.validation');

module.exports = {
  goOnline: rideValidation.coordinates,
  registerVehicle: Joi.object({
    type: Joi.string().trim().lowercase().valid(...VEHICLE_TYPES).required(),
    registrationNumber: Joi.string()
      .trim()
      .replace(/[\s-]/g, '')
      .uppercase()
      .pattern(/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/)
      .required()
      .messages({ 'string.pattern.base': 'registrationNumber must be an Indian registration number, e.g. HP01AB1234' }),
    make: Joi.string().trim().min(1).max(50).required(),
    model: Joi.string().trim().min(1).max(50).required(),
    color: Joi.string().trim().max(30),
    manufactureYear: Joi.number().integer().min(1990).max(new Date().getFullYear() + 1),
  }),
};
