const rideService = require('./ride.service');
const fareQuoteService = require('../pricing/fareQuote.service');
const env = require('../../config/env');
const { AppError } = require('../../utils/appError');
const { success } = require('../../utils/response');

const id = (req) => req.validated.params.rideId;

async function estimateFare(req, res) {
  const quote = await fareQuoteService.createEstimate(req.user, req.validated.body);
  return success(res, { status: 201, message: 'Fare estimate', data: { quote } });
}

/** Checked before validation, so a switched-off booking always answers 503. */
function requireBookingEnabled(req, res, next) {
  if (!env.RIDE_BOOKING_ENABLED) return next(new AppError(503, 'Ride booking is not available yet'));
  return next();
}

async function createRide(req, res) {
  const ride = await rideService.createRide(req.user, req.validated.body);
  return success(res, { status: 201, message: 'Ride requested. Looking for a captain.', data: { ride } });
}

async function listRides(req, res) {
  const rides = await rideService.listRides(req.user, req.validated.query);
  return success(res, { message: 'Rides', data: { rides } });
}

async function listAvailable(req, res) {
  const rides = await rideService.listAvailableRides(req.user);
  return success(res, { message: 'Ride requests near you', data: { rides } });
}

async function getRide(req, res) {
  return success(res, { message: 'Ride', data: { ride: await rideService.getRide(req.user, id(req)) } });
}

async function acceptRide(req, res) {
  const ride = await rideService.acceptRide(req.user, id(req), req.validated.body);
  return success(res, { message: 'Ride accepted', data: { ride } });
}

const messages = { arrive: 'Marked as arriving', start: 'Ride started', complete: 'Ride completed', cancel: 'Ride cancelled' };
const transition = (action) => async (req, res) => {
  const ride = await rideService.transitionRide(req.user, id(req), action, req.validated.body);
  return success(res, { message: messages[action], data: { ride } });
};

module.exports = { estimateFare, requireBookingEnabled, createRide, listRides, listAvailable, getRide, acceptRide, transition };
