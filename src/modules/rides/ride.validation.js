const Joi = require('joi');
const { RIDE_STATUSES } = require('./rideStatus');
const { VEHICLE_TYPES } = require('../vehicles/vehicleTypes');

// Strict numbers: "31.1" as a string is rejected; Joi also rejects NaN and Infinity.
const coordinates = {
  latitude: Joi.number().strict().min(-90).max(90).required(),
  longitude: Joi.number().strict().min(-180).max(180).required(),
};
const address = Joi.string().trim().min(3).max(300);
const place = Joi.object({ ...coordinates, address: address.required() });
const reason = Joi.string().trim().min(3).max(300);
const vehicleType = Joi.string().trim().lowercase().valid(...VEHICLE_TYPES).required();

// Fares, distances and durations are always computed by the server; sending them is an error.
const SERVER_ONLY = ['fare', 'totalFare', 'estimatedFare', 'finalFare', 'amount', 'price', 'distanceMeters', 'durationSeconds', 'pricingVersion', 'hillRoute'];
const serverOnly = Object.fromEntries(
  SERVER_ONLY.map((k) => [k, Joi.any().forbidden().messages({ 'any.unknown': '{{#label}} is calculated by the server and cannot be sent' })]),
);

module.exports = {
  coordinates: Joi.object(coordinates),
  estimateFare: Joi.object({
    vehicleType,
    pickup: Joi.object({ ...coordinates, address }).required(),
    destination: Joi.object({ ...coordinates, address }).required(),
    ...serverOnly,
  }),
  createRide: Joi.object({
    vehicleType,
    pickup: place.required(),
    destination: place.required(),
    quoteId: Joi.string().guid({ version: 'uuidv4' }).required(),
    ...serverOnly,
  }),
  rideParams: Joi.object({ rideId: Joi.string().guid({ version: 'uuidv4' }).required() }),
  acceptRide: Joi.object({ vehicleId: Joi.string().guid({ version: 'uuidv4' }) }),
  transition: Joi.object({ reason, ...serverOnly }),
  listRides: Joi.object({
    status: Joi.string().valid(...RIDE_STATUSES),
    limit: Joi.number().integer().min(1).max(100).default(20),
    offset: Joi.number().integer().min(0).max(100000).default(0),
  }),
  reason,
  SERVER_ONLY,
};
