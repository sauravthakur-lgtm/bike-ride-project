const Joi = require('joi');
const { VEHICLE_TYPES } = require('../vehicles/vehicleTypes');

// Strict numbers with at most 2 decimals (no silent rounding, no numeric strings).
const amount = (max) => Joi.number().strict().min(0).max(max).precision(2);
const rates = {
  baseFare: amount(5000),
  perKmRate: Joi.number().strict().greater(0).max(500).precision(2),
  perMinuteRate: amount(50),
  minimumFare: amount(5000),
  hillMultiplier: Joi.number().strict().min(1).max(3).precision(2),
  waitingChargePerMinute: amount(50),
};

module.exports = {
  pricingParams: Joi.object({ pricingId: Joi.string().guid({ version: 'uuidv4' }).required() }),
  listPricing: Joi.object({
    vehicleType: Joi.string().valid(...VEHICLE_TYPES),
    serviceZoneId: Joi.alternatives().try(Joi.string().guid({ version: 'uuidv4' }), Joi.string().valid('global')),
    active: Joi.boolean(),
  }),
  createPricing: Joi.object({
    vehicleType: Joi.string().trim().lowercase().valid(...VEHICLE_TYPES).required(),
    serviceZoneId: Joi.string().guid({ version: 'uuidv4' }).allow(null).default(null),
    currency: Joi.string().valid('INR').default('INR'),
    baseFare: rates.baseFare.required(),
    perKmRate: rates.perKmRate.required(),
    perMinuteRate: rates.perMinuteRate.required(),
    minimumFare: rates.minimumFare.required(),
    hillMultiplier: rates.hillMultiplier.default(1),
    waitingChargePerMinute: rates.waitingChargePerMinute.default(0),
    activate: Joi.boolean().default(false),
  }),
  // Rates only; vehicle type, area and currency define the configuration's identity.
  updatePricing: Joi.object(rates).min(1),
};
