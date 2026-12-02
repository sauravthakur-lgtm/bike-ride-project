const Joi = require('joi');

// Strict numbers: strings such as "31.1" are rejected rather than coerced. Joi also rejects NaN and Infinity.
const num = () => Joi.number().strict();

/**
 * Payload of `captain:location:update`. Never contains a captain or user ID:
 * the captain is always the authenticated socket's user.
 */
const captainLocationUpdate = Joi.object({
  rideId: Joi.string().guid({ version: 'uuidv4' }).required(),
  latitude: num().min(-90).max(90).required(),
  longitude: num().min(-180).max(180).required(),
  accuracy: num().min(0).max(1000).description('Metres (68% radius); fixes worse than 1 km are rejected'),
  heading: num().min(0).max(360).description('Degrees clockwise from north'),
  speed: num().min(0).max(70).description('Metres per second (70 m/s = 252 km/h)'),
  recordedAt: Joi.date().iso().required().description('When the device took the fix (ISO 8601)'),
});

module.exports = { captainLocationUpdate };
