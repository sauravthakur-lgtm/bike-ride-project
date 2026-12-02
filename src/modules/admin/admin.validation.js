const Joi = require('joi');
const { VERIFICATION_STATUSES } = require('../../utils/verification');
const rideValidation = require('../rides/ride.validation');

const uuid = Joi.string().guid({ version: 'uuidv4' }).required();
const page = {
  limit: Joi.number().integer().min(1).max(100).default(20),
  offset: Joi.number().integer().min(0).max(100000).default(0),
};
const position = Joi.array().ordered(
  Joi.number().strict().min(-180).max(180).required(),
  Joi.number().strict().min(-90).max(90).required(),
).length(2);
const ring = Joi.array().items(position).min(4);
const polygon = Joi.array().items(ring).min(1);

module.exports = {
  captainParams: Joi.object({ captainId: uuid }),
  vehicleParams: Joi.object({ vehicleId: uuid }),
  zoneParams: Joi.object({ zoneId: uuid }),
  reviewList: Joi.object({ status: Joi.string().valid(...VERIFICATION_STATUSES, 'all').default('pending'), ...page }),
  listRides: rideValidation.listRides,
  reasonBody: Joi.object({ reason: rideValidation.reason.required() }),
  approveVehicle: Joi.object({
    insuranceExpiry: Joi.date().iso().greater('now').required(),
    commercialApproved: Joi.boolean().default(false),
    permitNumber: Joi.string().trim().min(3).max(50).when('commercialApproved', { is: true, then: Joi.required() }),
    permitExpiry: Joi.date().iso().greater('now').when('commercialApproved', { is: true, then: Joi.required() }),
  }),
  createZone: Joi.object({
    name: Joi.string().trim().min(2).max(100).required(),
    boundary: Joi.alternatives()
      .try(
        Joi.object({ type: Joi.string().valid('Polygon').required(), coordinates: polygon.required() }),
        Joi.object({ type: Joi.string().valid('MultiPolygon').required(), coordinates: Joi.array().items(polygon).min(1).required() }),
      )
      .required()
      .messages({ 'alternatives.match': 'boundary must be a GeoJSON Polygon or MultiPolygon in [longitude, latitude] order' }),
    isActive: Joi.boolean().default(false),
    hillPricing: Joi.boolean().default(false),
  }),
  updateZone: Joi.object({ isActive: Joi.boolean(), hillPricing: Joi.boolean() }).or('isActive', 'hillPricing'),
};
